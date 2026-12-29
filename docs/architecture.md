# Architecture

## Model routing

All Russian and English summaries use GPT-6 Luna through AI Gateway Unified Billing. This includes
manual and agent saves, queue redelivery, resummarization, and regeneration after a failed source
check. A timeout, provider error, or failed validation after the allowed retry switches to Claude
Haiku 5.5 through the same Gateway, so an outage of the Gateway or its credits stops both models.
With only one call left, Luna runs once.

Clef Flash verifies summaries and ranks articles through the `AI` binding with Workers AI Standard
Billing. Ranking sends one bounded topic/skip decision per candidate in batches of up to 20 and
feeds the ranked decisions into the same deterministic selection rules described in
[the scraping agent docs](scraping-agent.md#ranking-diversity-aware-not-just-newestmost-relevant).
`RANK_MODEL` defaults to `@cf/cloudflare/clef-flash`; setting it to another catalog model ID uses
the Gateway-backed chat-ranking path.

`CF_AI_GATEWAY_ID` selects the authenticated Gateway used for Luna, embeddings, and configured chat
rankers or judges. Use Unified Billing credits, Workers AI billing set to **Unified billing**, and
no stored provider keys. Gateway requests omit provider credentials and disable payload logging. See
[Deploy your own (fork)](../README.md#deploy-your-own-fork).

### Validation profiles

Every summary is checked against a content-quality bar before it's persisted (title length, tldr
length, bullet count/length, body paragraph count/length, and a duplicate-content heuristic — see
`validateSummary` in `packages/api/src/pipeline/summarize.ts`) — an LLM response that fails gets one
corrective retry naming the specific violations, then the article is marked `'failed'` rather than
storing a substandard summary. Production uses **STRICT** for both models and languages. The
**RELAXED** profile describes the historical Workers AI comparison and its fixtures.

**Neither tier is a fixed table of numbers anymore.** Both are _derived_ from one owner setting —
`SUMMARY_BODY_TARGET_CHARS` — by `deriveSummarySpec()` in `summarize.ts`, and the exact same derived
object feeds both the prompt (`buildSystemPrompt`) and the validator (`validateSummary`), so there's
no separate "prompt number" and "validator number" that can drift out of sync with each other.

### Summary length (`SUMMARY_BODY_TARGET_CHARS`)

`SUMMARY_BODY_TARGET_CHARS` ([vars] in `wrangler.toml`, default `800`, valid range `400`–`4000`) is
how much summary you want to read — the target _total_ body length in characters, across all
paragraphs, for the (Russian-only, see
[Russian-first summaries & lazy English](#russian-first-summaries--lazy-english) below) generated
summary. For a long article the target grows to a quarter of its text, up to three times the
setting: with the default, 800 characters for texts up to 3,200, 2,000 for 8,000, and 2,400 from
9,600 on (`deriveArticleSpec`). Everything else derives from the resulting target, except the tldr
minimum, which always uses the setting:

- **Paragraph count** widens as the target grows, based on the tier your target falls into (≤900,
  ≤2000, beyond): STRICT gets 2, 2–3, or 3–4 paragraphs; RELAXED gets one extra paragraph of
  headroom on the upper end of whichever tier STRICT lands in (2–3, 2–4, or 3–5) — Llama's shorter
  natural paragraphs need more of them to add up to a comparable total.
- **Per-paragraph length**: STRICT's per-paragraph target is `target ÷ paragraph-count`; RELAXED's
  is computed from a _scaled-down_ effective target (`round(target × 0.7)`) instead of the raw
  setting — Llama reliably writes shorter paragraphs than Claude given the same numbers, so RELAXED
  asks for what it actually produces rather than a STRICT-shaped target under a different name. Both
  tiers' prompts state `aim for ± 25%` of their own per-paragraph target, and the prompt's stated
  `{min}`–`{max}` sizing band widens further, and in **opposite directions per tier**: STRICT
  `−40%/+60%` (more room above — Claude-class models overshoot, not undershoot), RELAXED `−55%/+40%`
  (more room below — Llama undershoots instead), both floored so even a small target still yields a
  real paragraph (STRICT ≥ 250 chars, RELAXED ≥ 120) — no more silent, always-700 ceiling regardless
  of what you asked for. Because RELAXED derives its ceiling from both a smaller effective target
  _and_ a smaller high-side widening factor, its absolute paragraph ceiling can end up _lower_ than
  STRICT's at the same setting — that's intentional, not a bug: each tier's bounds are calibrated to
  its own model's actual overshoot/undershoot behavior, not to RELAXED being wider on every single
  axis. **This prompt-facing number is the _soft_ max** — see
  [Asymmetric validation](#asymmetric-validation-undershoot-fails-moderate-overshoot-doesnt) below
  for what the validator actually enforces, which is more forgiving than what the model is told to
  aim for.
- **tldr minimum**: STRICT is `max(150, 15% of target)` capped at 350 characters; RELAXED is 75% of
  whatever STRICT computes to — from the raw target, not the scaled-down effective one.
- **Bullets** don't scale with the target — they're about the _count_ of scannable facts, not prose
  volume, so both tiers keep their original ranges (STRICT 4–7 × 40–220 chars, RELAXED 3–7 × 30–220
  chars — 220 is likewise a soft max, see below).
- **`max_tokens`** scales with the raw target too, clamped to `[1500, 5000]` — see
  [Russian-first summaries & lazy English](#russian-first-summaries--lazy-english) below for the
  exact formula and why those numbers are what they are.

A bad override (missing, non-numeric, or outside `[400, 4000]`) falls back to the `800` default and
logs a warning naming the rejected value — never a broken or nonsensical prompt.

### Asymmetric validation: undershoot fails, moderate overshoot doesn't

Every per-item character bound above (body paragraph length, bullet length) is really **two**
ceilings, not one: `softMax` (the exact number quoted in the prompt and in the paragraphs above —
unchanged by this section) and `hardMax = round(softMax × 1.5)`, which is what `validateSummary()`
actually rejects on. The floor (`min`) is still a single hard bound — undershoot is a real quality
problem (a paragraph that's too short is thin, unhelpful prose), but a live incident showed the
opposite direction wasn't: a summary failed outright over `body_en` at 854 characters (old hard max
768) and `bullets_en` at 229 (old hard max 220) — a handful of characters of _extra, real detail_
burning a corrective retry for no reader-facing harm. So now:

- `length < min` → violation (unchanged).
- `softMax < length <= hardMax` → **passes**, logging
  `validation_soft_overshoot {field, got,
  softMax}` for visibility — this is pure observability,
  never a retry.
- `length > hardMax` → violation, worded "is extremely long" (not the generic "must be between X and
  Y") — still gets the existing corrective retry naming the exact paragraph and its aim-for band.

At the default target (STRICT), that's a 768-char soft max but a 1152-char (`768 × 1.5`) hard one
for body paragraphs, and a 220/330 soft/hard split for bullets, in both languages, both tiers.

**Rescuing rows that failed under the old, stricter bounds:**
`POST /api/admin/heal/revalidate-failed` (already existed for the exact same reason after the
previous prompt recalibration) matches on the error prefix
`'internal: summarize: summary validation'` regardless of the specific violation text — since every
row that failed on moderate overshoot under the old bounds has exactly that error shape, this
endpoint catches them with no changes of its own. Run it once, as the owner, after this change
deploys.

**Known edge case:** at the smallest allowed target (`400`), STRICT's 250-character paragraph floor
sits _above_ the prompt's own "aim for 150–250" band — the enforced minimum and the suggested target
briefly disagree at that one boundary. Harmless (the model still has a valid 250–280 range to land
in) but worth knowing if you dial the setting all the way down.

**The few-shot example in the prompt is calibrated for the _default_ target (800).** With a heavily
non-default `SUMMARY_BODY_TARGET_CHARS`, it still illustrates the right _structure_ (what a
paragraph vs. a bullet vs. a tldr should look like), but its exact character counts won't match your
target — the sizing block above it (the actual `{min}`–`{max}`, "aim for X–Y", "~N characters total"
numbers) is what the model is expected to follow for the real request.

**Why RELAXED is genuinely relaxed (not just STRICT under a different name):** an earlier version of
this derivation scaled both tiers off the _same_ raw target and only let RELAXED's floor differ from
STRICT's — at the default 1200-char target that floor rarely bound, so the two tiers converged onto
nearly identical body-paragraph bounds. Live-testing a real Wikipedia article in Workers AI mode
caught this directly: 2/2 runs failed on paragraph-length undershoots in the 240–290 character range
that a genuinely permissive RELAXED profile should accept. The fix is the effective-target scaling
(RELAXED derives its per-paragraph size from `round(target × 0.7)`, not the raw target — Llama
reliably writes shorter paragraphs than Claude given the same numbers) and wider paragraph-count
range described above — RELAXED's bounds are now provably more permissive than STRICT's at every
target (lower floor, wider paragraph-count range), not just at the smallest one, and a follow-up
live-verify run (2 real articles, workers-ai mode, 3 total attempts including one retry) confirmed
it: **zero of those attempts failed on a paragraph-length violation** — one article passed cleanly
first-try with 162–225-char paragraphs that the old formula would have rejected outright; the other
failed twice, but on unrelated validation rules (a bullet duplicating the tldr, then a paragraph/
bullet _count_ miss) rather than length, meaning the specific regression this fix targets is
resolved even though that historical Workers AI run still had other validation errors.

**Why STRICT's ceiling widened again (asymmetrically) after that fix:** at the default target, the
formula above initially gave STRICT a symmetric `±40%` ceiling of 672 characters — but real Claude
output, produced _with_ this prompt's sizing block already in place, hit 709–716-character
paragraphs and kept failing validation on overshoot. Claude-class models overshoot; they don't
undershoot the way Llama does, so the fix widened STRICT's ceiling specifically (`+60%`, giving 768
at the default target — comfortably above the observed 709–716) while leaving STRICT's floor and
RELAXED's whole profile untouched. Two earlier live observations of 796–857-character paragraphs
predate the sizing block being added to the prompt at all, so they aren't evidence against this
specific fix; they're a data point that a sizing-block-equipped STRICT still occasionally clears
768, in which case the next knob to reach for is a smaller `SUMMARY_BODY_TARGET_CHARS` (which
shrinks every derived bound proportionally) rather than widening the ceiling further and further —
if you see repeated overshoot failures on Gateway summaries, that's the signal to check the
health-report's failure counts and consider lowering the target instead.

**Rescuing a backlog after changing this setting:** articles that failed with a
`'internal:
summarize: summary validation'` error under the _old_ bounds might well pass under new
ones. `POST
/api/admin/heal/revalidate-failed` (owner-only) re-enqueues every such article
regardless of its healing attempt count, resetting that count first — run it once after changing
`SUMMARY_BODY_TARGET_CHARS` (or after any prompt/validation change) to sweep up the backlog instead
of retrying each one by hand. Responds `202 {count}`.

## Russian-first summaries & lazy English

The owner reads Russian only. Emitting both a Russian and an English edition in the same LLM
response doubles output tokens for a language nobody reads by default, and was a real cause of
`max_tokens` truncation on longer targets. As of Task 35, a fresh summarization request generates
**only** the Russian fields (`title_ru`, `tldr_ru`, `bullets_ru`, `body_ru`, `tags`,
`lang_original`) — the `_en` fields are gone from the JSON schema, the system prompt, both
validation profiles, and the few-shot example. Articles summarized before this change keep whatever
English content they already have (no backfill, no deletion) — the `_en` fields on `SummaryJson` are
optional now, not removed, so old rows still round-trip correctly.

**`max_tokens` formula (RU-only).** Russian is roughly 2–3× more token-expensive per character than
English (Cyrillic tokenizes less efficiently), so halving the old RU+EN budget would have been the
wrong arithmetic — the formula below is derived from scratch in RU-only terms:

```
ENGLISH_TOKENS_PER_CHAR   = 0.25              (~4 chars/token, standard rough estimate)
CYRILLIC_TOKEN_MULTIPLIER = 2.5               (middle of the commonly-cited ~2-3x range)
CYRILLIC_TOKENS_PER_CHAR  = 0.25 * 2.5 = 0.625

RU_OVERHEAD_CHARS = 2100   (everything besides the body: up to 7 bullets * 220 chars = 1540,
                            tldr ~350, title ~90, tags/JSON structure ~100 — rounded up)
MAX_TOKENS_SAFETY_MARGIN  = 1.25              (run-to-run variance headroom)

maxTokens(targetTotalChars) = clamp(
  ceil((RU_OVERHEAD_CHARS + targetTotalChars) * CYRILLIC_TOKENS_PER_CHAR * MAX_TOKENS_SAFETY_MARGIN),
  MIN_MAX_TOKENS = 1500,
  MAX_MAX_TOKENS = 5000,
)
```

At `SUMMARY_BODY_TARGET_CHARS` = 400 / 800 / 1200 / 2000, this yields **1954 / 2266 / 2579 / 3204**
tokens respectively (all four exact values are asserted in `summarize_test.ts`). The formula is
identical for both validation profiles (STRICT/RELAXED) — only the body-length targets those
profiles derive differ, not this calculation.

**Lazy English generation.** English is now opt-in and owner-only, generated independently from the
article's stored `full_text` — never by translating the Russian summary, for the same reason the
original RU/EN generation was independent (translating a summary risks compounding whatever the
summary itself already dropped or paraphrased).

- `POST /api/admin/articles/:id/translate` (Access-protected) enqueues an EN-generation job on the
  same queue/provider stack as regular summarization. It requires the article to be `ready` with
  stored `full_text`; if `en_generated_at` is already set it's a `200` no-op (idempotent — safe to
  call repeatedly without checking first), otherwise it enqueues and returns `202`. The job merges
  the resulting `title_en`/`tldr_en`/`body_en`/`bullets_en` into `summary_json`, sets
  `en_generated_at`, and never touches the article's RU content or `status`.
- Resummarizing an article's RU content always clears `summary_en`/`en_generated_at` back to `null`
  — a stale English edition describing content that's since been rewritten in Russian is worse than
  no English edition, and the owner can just call `.../translate` again.
- **In the SPA:** the RU/EN toggle in the header is **owner-only** — a visitor always gets the
  Russian feed with no language switch at all. When the owner switches to EN, any visible, `ready`
  article without an English edition yet renders a "preparing English version" skeleton instead of
  silently falling back to Russian, and the SPA fires `.../translate` for that card automatically
  (capped at 5 concurrent requests across the whole page, never in bulk — see
  `lib/translateQueue.ts`), then polls on the same schedule as any other pending work until
  `en_generated_at` appears. Articles that already have English (summarized before this change, or
  already translated) render normally in EN mode immediately.

## Faithfulness check

After a summary validates, an independent judge checks its claims against the source before
publication. ClipFeed uses **Clef Flash** through the Workers AI binding with Standard billing.

**Config (`[vars]` in `wrangler.toml`, or override in `.dev.vars`):**

- `FAITHFULNESS_CHECK` (default `"true"`) — master on/off. Only the literal `"false"` disables it:
  no judge call, no `faithfulness_*` columns written, the pipeline behaves exactly as it did before
  this feature existed.
- `FAITHFULNESS_ENFORCE` (default `"true"` as of Task 42) — a `'fail'` verdict now drives ONE
  automatic remediation attempt instead of staying purely observational:
  1. **Surgical repair first, no LLM call:** if every unsupported/contradicted claim maps to a
     bullet (never the tldr or a body paragraph), those bullets are dropped and nothing else — no
     re-judge needed, since the flagged claims are known and removed by construction.
  2. **Otherwise, one informed regeneration:** re-summarize with the judge's flagged claim text fed
     back into the prompt ("a previous attempt included claims not supported by the source: …; stay
     strictly within the article; do not infer or add detail"), then re-judge once.

  Whatever that single attempt produces: an **agent-picked** article still `'fail'` afterward is
  permanently discarded (`status: 'failed'`,
  `error: 'faithfulness: summary not supported by
  source'`, and auto-archived — the reader never
  sees it, consistent with how exhausted agent failures are already handled elsewhere). An
  **owner-added** article (manual/extension/telegram) always stays `'ready'` and visible regardless
  of the final verdict — the owner decides what to do with their own saves. This never repeats for
  the same article, even across a later resummarize or heal cycle (tracked by
  `articles.faithfulness_enforced_at`) — a second `'fail'` on an already-enforced article is
  recorded as a signal only, same as the fully-off behavior below. Only the literal `"false"`
  reverts to the original signal-only behavior: verdict stored, article proceeds to `'ready'`
  regardless, no remediation ever attempted.
- `FAITHFULNESS_JUDGE_MODEL` selects the judge. This repository configures
  `@cf/cloudflare/clef-flash`. Deployments that omit the setting use
  `@cf/meta/llama-3.3-70b-instruct-fp8-fast` through AI Gateway.

**Long articles:** the pipeline keeps up to 100,000 characters of an article. The judge's context is
smaller, so it reads a source above 30,000 characters in overlapping parts of that size, up to four
calls. A claim is supported if any part supports it. An answer about one part counts as unsupported
if Clef Flash is less than 60% confident in it. If a part gets no usable answer, no verdict is
recorded.

**How it works:** the judge is given the numbered claims (the tldr + each bullet + each body
paragraph — RU fields, since Task 35 made summarization Russian-only by default; see
[Russian-first summaries](#russian-first-summaries--lazy-english) above) and the same extracted
source text the summarizer saw, and returns `supported`/`unsupported`/`contradicted` per claim. Chat
judges can also supply a source quotation. Any single `contradicted` claim fails the article
outright; otherwise the unsupported-claim ratio decides `pass` (≤34%), `weak` (34–60%), or `fail`
(>60%) — see `packages/api/src/pipeline/faithfulness.ts` for the exact thresholds. Task 42 raised
these from the original 25%/50%: a local investigation (6 real articles reproduced through the full
pipeline, no production access in that sandbox) found the judge's citation-forcing design can
mislabel a legitimate claim that synthesizes facts stated across several separate source sentences —
a real, if modest, source of noise. The thresholds now carry a bit more headroom against that
specific failure mode without weakening the disqualifying-contradiction rule or requiring a judge
model change; see the source comment for the full investigation writeup, including the two REAL
hallucinations (an invented statistic, a claim contradicting the source's own stated specifics) the
judge caught correctly in that same sample.

**Cross-lingual caveat:** the source article is usually English while the summary being judged is
now Russian by default (it was the reverse before Task 35, when EN was the judged language and RU/EN
were both always generated). The judge prompt explicitly tells the model that the claim and the
source may be in different languages and that it must judge MEANING, not wording or language match —
but this is inherently a harder task for the judge than same-language verification was, and verdict
quality (especially the supported/unsupported boundary) may be less reliable than before. Watch the
`pass`/`weak`/`fail`/`null` breakdown in `GET /api/admin/health-report` over time and reconsider
`FAITHFULNESS_JUDGE_MODEL` or `FAITHFULNESS_ENFORCE` if the weak/fail rate climbs higher than you'd
expect from the source material.

A judge failure (timeout or unusable output after one retry) never blocks a good summary — it's
recorded as a `null` verdict and the article proceeds normally either way. The judge call does
**not** count against the paid summarization budget above (`DAILY_SUMMARY_LIMIT`) — it has its own
uncapped KV counter purely for observability, visible in `GET /api/admin/health-report` alongside a
pass/weak/fail/null breakdown across every article.

**In the SPA (Task 42):** the badge is now internal quality instrumentation, not a reader-facing
disclaimer — a `'weak'`/`'fail'` verdict shows the small amber badge ("needs review"/"possibly
inaccurate") in **owner mode only**. A visitor never sees it, in either verdict state; a reader
comes to read, not to audit the pipeline, and the old copy implied doubt about the ORIGINAL article
rather than our own summary. `'pass'` and `null` (disabled/never checked) still show nothing at all,
for everyone. The badge is a tooltip trigger (`Tooltip.tsx`/`lib/tooltip.ts`, no external library)
explaining in plain language what the badge means and that a separate AI model did the checking —
hover or keyboard-focus on desktop, tap on touch (dismissed by an outside tap or Escape). The
owner-only expanded-card footnote additionally resolves each unsupported/contradicted judge claim
back to the actual summary sentence it flagged (not just a count — a bare number gave the owner
nothing to act on) using the same claim-index ordering the automatic-remediation retry relies on
(`shared/src/faithfulness-claims.ts`), plus a hint that the 🔁 resummarize button (present on every
card regardless of verdict) sometimes clears the flag by producing a different summary.

**Spot-checking the judge:** `POST /api/admin/articles/:id/reverify` (owner-only, `202`) re-runs
only the faithfulness stage against an already-summarized article's stored text and summary — no
re-fetch, no re-summarize, no status change — a cheap way to see how the judge scores a specific
article without touching anything else.

## Article images

After extraction, the pipeline reads the fetched page's `og:image` (falling back to `twitter:image`)
and, if present, downloads it into a dedicated R2 bucket for the article's card and link previews.
Only a publisher-provided image explicitly intended for link previews is ever used, cached, or shown
— never anything scraped from the article body itself — and it's always displayed with an
attribution caption naming the source domain (see below). Images are strictly optional: no
`og:image` tag, a download failure, or the feature being disabled all leave the article completely
unaffected — nothing about the summary or its status depends on whether an image was found.

**Fork setup:** `deno task setup` provisions the `clipfeed-images` R2 bucket the same way it
provisions D1/KV/Queues/Vectorize (create-or-reuse, patches nothing since a bucket name — like a
queue or Vectorize index name — has no id to write into `wrangler.toml`). Without the bucket
provisioned (fresh fork that hasn't run setup yet), the `IMAGES` binding is simply absent and the
image stage silently skips storing anything — same graceful-degradation story as Vectorize/Queues.

**Download path:** the image URL goes through the exact same SSRF-safe fetch guard as article
fetching (`ssrf.ts`'s `safeFetchImageBytes`) — http/https only, private IP ranges rejected,
redirects re-validated at each hop — with its own 10-second timeout and 5 MB size cap. Content-Type
must be `image/jpeg`, `image/png`, `image/webp`, or `image/gif`; **SVG is explicitly rejected** (an
SVG can carry embedded scripts, unlike a raster image). At most one image is stored per article,
keyed `articles/<id>.<ext>` in R2. `IMAGES_ENABLED` ([vars] in `wrangler.toml`, default `"true"`)
disables the whole feature — only the literal `"false"` skips extraction/ download/storage entirely.

**Serving:** `GET /img/:id` (public, no auth — the feed itself is public) streams the R2 object with
`Cache-Control: public, max-age=31536000, immutable` and the stored content type; `404` when the
article has no image.

**In the SPA:** a collapsed card with an image shows a small thumbnail, right-aligned, with the
title/TL;DR/tags reflowing beside it (a card with no image renders exactly as before — this is
purely additive). An expanded card shows the image full-width above the TL;DR, with a caption line
("Изображение: `<domain>`" / "Image: `<domain>`") naming the site the image came from — the
attribution the paragraph above promises. Both use `loading="lazy"`, `decoding="async"`, and
explicit width/height to avoid layout shift; a failed image load hides the element gracefully
instead of showing a broken-image icon.

**Telegram:** the drip post uploads the article's image directly via `sendPhoto` (see
`telegram-publish.ts`), with the post text as the photo's caption (Telegram's 1024-char caption
budget, vs. 4096 for a plain text message — bullets are trimmed first, then the TL;DR, same priority
order both budgets share). This sidesteps Telegram's link-preview crawler entirely, which never
renders a preview for this instance regardless of `og:image`/`link_preview_options` tuning (see Task
46/47's investigation in the PR history — `/a/:id` and `/img/:id` are both reachable and correctly
tagged from the outside, so the failure isn't ours to fix by tuning further).

`sendPhoto` is skipped, falling back to the original `sendMessage` + OG-tag/`link_preview_options`
post, whenever there's nothing eligible to upload: no image on the article, no `IMAGES` binding
configured, the image's aspect ratio or combined width+height exceeds Telegram's own photo limits
(`photoDimensionsWithinLimits`), the stored object is missing or its content-type isn't recognized,
it exceeds Telegram's 10 MB photo cap, or the R2 read itself fails. A `sendPhoto` call that fails
outright (network/API error) is never caught here — the candidate simply isn't marked published, so
the next drip tick retries it, the same self-healing behavior as any other transient
Telegram/network failure.

**Removal:** `DELETE /api/admin/articles/:id/image` (Access-protected) purges just the stored R2
object and clears `image_key`/`image_source_url`/`image_width`/`image_height` — without touching the
rest of the article — for when only the image itself is the concern (e.g. a takedown or licensing
request). `DELETE /api/admin/articles/:id` removes the whole article when that's what's needed
instead. See [robots.txt & bot transparency](#robotstxt--bot-transparency) below.

## robots.txt & bot transparency

Before any server-side article fetch, the target host's `robots.txt` is loaded (KV-cached for 24h)
and evaluated against the generic `User-agent: *` group — this fetcher never declares a distinct bot
identity (see below for why) — with a small parser (`packages/api/src/pipeline/robots.ts`):
user-agent group selection, `Allow`/`Disallow` with longest-match-wins (ties favor `Allow`), `*`/`$`
wildcards, and `Crawl-delay` (honored with a plain `await` right before the fetch — the queue is
sequential, so no per-host scheduler is needed). Any failure along the way — a non-200 response, a
network timeout, unparseable content, even a KV read/write error — is treated as fully **allowed**,
the standard lenient default: `robots.txt` is an opt-in signal, and a failure on our own
infrastructure must never silently block ingestion the way a real `Disallow` would.

**Enforcement differs by how an article enters the system:**

- **Scraping agent candidates** (`agent-pool.ts`) — a disallowed candidate is dropped before
  ranking, so no LLM spend is wasted on it; logged as `pool_dropped_robots`.
- **Manual add / Telegram link** (`POST /api/admin/articles`, or pasting a link to the bot) — a
  disallowed URL gets `409 {"error": "robots_disallowed", "host": "..."}` instead of being saved,
  but the owner can override it: `?force=1` on the endpoint, or resend the same link to the bot with
  "force" appended. The owner may legitimately want to save a page they can already read themselves.
- **Chrome extension** — entirely unaffected. It extracts the page's HTML client-side, in the user's
  own already-open tab, and submits that directly; the server never fetches the page itself, so
  there's nothing for `robots.txt` to gate.
- **Article images** — follow the exact same verdict as their article: a disallowed article's HTML
  is never fetched, so its `og:image` is never even discovered.

`ROBOTS_RESPECT` (`[vars]`, default `"true"`) turns off every check above — only the literal
`"false"` disables it, reverting server-side fetches to how they behaved before this feature
existed.

**Why the fetcher's User-Agent stays a plain browser string:** an audit of this project's own live
instance ([docs/robots-audit.md](robots-audit.md)) found zero of the ten configured RSS sources
disallow a generic bot fetch of an actual article path — only _named_ AI-training crawlers (GPTBot,
ClaudeBot, CCBot, etc.) are singled out — and only 1 of 92 real saved articles would have been
dropped by honoring `robots.txt` (a Nitter mirror that blocks every bot, already separately caught
by the thin-host filter). Declaring a bot identity, by contrast, would likely cost _more_: several
of those same sources maintain long, actively-curated blocklists that target exactly that signal.

**Public transparency page:** `GET /bot` (linked from the site footer) explains what ClipFeed is,
that it publishes attributed summaries with a link to the original rather than republishing article
text, roughly how many articles it adds per day, whether this instance currently honors
`robots.txt`, and how to request a removal — via `CONTACT_EMAIL` (`[vars]`, empty by default; the
removal section is omitted entirely while it's unset) and/or `REPO_URL`.

## Database

Apply migrations locally with:

```
deno run -A npm:wrangler d1 migrations apply DB --local
```

Against your real (remote) database, `deno task setup` applies migrations for you — see
[Deploy your own (fork)](../README.md#deploy-your-own-fork).

**Forkers note:** `wrangler.toml` is committed with `"PLACEHOLDER"` as the `database_id` and KV
`id`. `deno task setup` replaces them with your own, and also replaces ids it finds there that are
not in your account. For deploys from GitHub Actions the ids can come from repository variables
instead, see [Deploying from GitHub Actions](../README.md#deploying-from-github-actions).

## Queue-based pipeline execution

Every article's fetch → extract → summarize → persist pipeline runs inside a Cloudflare Queues
consumer, not inline in the request handler. The reason: `ctx.waitUntil()` (what earlier versions of
this app used) hard-caps at 30 seconds after the response is sent, and an unsettled promise is
cancelled outright at that point — a silent isolate teardown, not a catchable exception. Large
articles' Workers AI summarization calls have been measured well past 30 seconds; every past
`"timeout: processing did not complete"` incident traces back to this cap. A queue consumer
invocation gets minutes of wall time instead, so the `SUMMARIZE_CALL_TIMEOUT_MS` guard (see
`summarize.ts`) can actually fire and turn a slow call into a clean `'failed'` row instead of the
article getting stuck.

Mutating endpoints and the scraping agent enqueue a small
`{ kind, articleId, notify?, queueMessageId
}` message (see `QueueMessage` in
`packages/shared/src/types.ts`) onto the `clipfeed-jobs` queue instead of running the pipeline
directly; the same Worker's `queue()` export (`index.ts`) consumes it. `kind: 'process'` runs the
full pipeline; `kind: 'resummarize'` re-runs just the summarize step. Extension-submitted HTML (up
to 2MB) is too large for a Queues message body (128KB limit), so it's handed off through KV instead
— see `queue.ts`'s `stashPendingHtml`/`takePendingHtml`. Batch size is 1: one article per consumer
invocation, so one slow summarization never blocks another queued article. Every successful enqueue
logs `queue_started` with a producer-generated `queueMessageId` (a `crypto.randomUUID()`, since
Cloudflare's real `Queue.send()` returns no id), and every consumer invocation echoes that same id
in its `queue_received` (first line) and `queue_done` (last line, with
`articleId`/`kind`/`outcome`/`duration_ms`) logs — so a `wrangler tail` window always shows a life
sign for a message and lets you correlate producer and consumer log lines for the same delivery,
rather than a silent gap if something goes wrong before the pipeline itself gets to log anything.

**Stale-pending sweep (two timeouts, not one):** a consumer invocation sets `processing_started_at`
as the very first thing it does (`queue.ts`'s `processQueueMessage`, before even reading the article
row), so the sweeper (`sweepStalePending` in `articles/db.ts`) can tell "queued but never picked up
by a consumer" apart from "a consumer picked it up and the pipeline itself is stuck" — two very
different failure modes that used to share one clock measured from `added_at`, which punished a
message stuck behind a queue backlog for wait time it never caused. Two independent env vars, two
distinct error strings:

- **`PENDING_TIMEOUT_MIN`** (default `12`) — from `processing_started_at`; a pipeline invocation
  that's been running longer than this is presumed hung and marked `'failed'` with
  `"timeout: processing did not complete"`. The pre-persist model waits are bounded at roughly ten
  minutes: two summary generations (up to 120 seconds each, including fallback) and two judge checks
  (up to 180 seconds each). The remaining time covers fetch, extraction and persistence.
- **`QUEUE_WAIT_TIMEOUT_MIN`** (default `90`) — from `added_at`, only for rows where
  `processing_started_at` is still `NULL`; a message that's been sitting in the queue this long
  without a consumer ever touching it is marked `'failed'` with `"queue: never picked up"`.
  Classified `transient` by `classifyFailure` (same reasoning as `PENDING_TIMEOUT_MIN`'s sibling
  error above — a message not yet delivered says nothing about whether a fresh enqueue of the same
  article would also stall), so the self-healing sweep retries it automatically; see "Burst
  behavior" below for how this default was sized.

Both branches re-check `status = 'pending'` inside their own `UPDATE`'s `WHERE` clause (not a stale
prior `SELECT`), so a pipeline that completes concurrently with a sweep always wins — the sweep
simply becomes a no-op for that row rather than clobbering a real result.

The pipeline itself guarantees a terminal `'ready'`/`'failed'` row for every invocation it actually
runs (see `pipeline.ts`) — but that guarantee only covers messages the consumer gets to run at all.
A message that's dropped before ever reaching a consumer invocation, or that exhausts `max_retries`
on a genuine infrastructure error, previously left its article stuck `'pending'` until the sweeper's
timeout with no record of what happened. `clipfeed-jobs`' consumer now has a
`dead_letter_queue = "clipfeed-dlq"`: Cloudflare routes an exhausted message there automatically,
and the same Worker's `queue()` export consumes it too (`batch.queue` tells the two apart) — it
marks the referenced article `'failed'` with `"queue: processing failed after retries"` and logs
`queue_dead_letter`, skipping articles that are already terminal (idempotent, so a message that
dead-letters after the pipeline itself already wrote a real result doesn't clobber it). This closes
the gap: no queue path can leave an article non-terminal, regardless of the failure mechanism.

**Burst behavior:** the daily agent enqueues up to `AGENT_DAILY_PICKS` messages in a tight loop (see
[Daily scraping agent](scraping-agent.md)), all landing in the queue within milliseconds of each
other. A live 10-message burst showed at least two messages only succeeding on their **second**
delivery attempt — `queue_received`'s `attempt` field showed `2`, with no visible first-attempt log
in that observation window. This is consistent with (though not conclusively proven to be)
contention from Cloudflare's automatic consumer-concurrency scaling spinning up several invocations
at once to drain a sudden backlog; it could equally be an artifact of when a manual `wrangler tail`
session was attached relative to the burst, since tail only shows logs from the moment it connects
onward. Either way, `max_concurrency = 3` on the `clipfeed-jobs` consumer now caps how many
invocations run concurrently — a cheap, reversible, latency-insensitive change for a background job
(nothing here is user-facing-request-latency sensitive) regardless of which explanation is right.
The existing terminal-state guarantee + DLQ consumer + healing sweep already fully bound the actual
risk: with `max_retries = 2` (3 attempts total) and every observed message in that incident
recovering by attempt 2, no message reached the DLQ and no article was left stuck — a message that
exhausted all 3 attempts would land in the DLQ and get terminal-failed there anyway, then get picked
up by the self-healing sweep like any other transient failure.

For a burst of up to 20 picks with three consumers, the last batch can wait through six earlier
batches. The default 90-minute wait leaves headroom for those invocations and queue retries. See
`classify-failure.ts`.

**Forkability / graceful degradation:** if the `JOBS` binding isn't available (the queue hasn't been
provisioned yet, or any environment that hasn't wired `[[queues.producers]]`), the app falls back to
the pre-Queues `ctx.waitUntil()` behavior with a logged warning (`queue.ts`'s `enqueueArticleJob`) —
large articles may hit the 30s cap again in that mode, but nothing crashes. `deno task setup`
provisions both queues (`wrangler queues create clipfeed-jobs` and `clipfeed-dlq`, reusing existing
ones of those names if present) — **run it once, before your first deploy**, since `wrangler deploy`
needs both queues to already exist to bind `[[queues.producers/consumers]]` (including the
`dead_letter_queue` reference) to them. Cloudflare Queues is on the Workers free plan (10,000
operations/day across reads/writes/deletes, 24h max retention) — the DLQ's own traffic is normally
zero, so it doesn't meaningfully add to that budget.
