# Daily scraping agent

Once or twice a day (see [Schedule and manual trigger](#schedule-and-manual-trigger) below), the
agent reads a small set of trusted sources, ranks the last 24h of candidates against your interests
with one cheap LLM call, and runs the top `AGENT_DAILY_PICKS` through the normal extract → summarize
→ persist pipeline — same as any other capture path, just self-initiated (`added_via: "agent"`). The
SPA already highlights the newest agent-added article from today with a "pick of the day" badge; no
separate review step exists — a pick that turns out uninteresting is just another card you can
archive.

**`AGENT_DAILY_PICKS`** ([vars] in `wrangler.toml`, shipped default `15`, valid range `1`–`20`, code
fallback `20` if unset/invalid) is how many candidates the agent saves **per run**, not per day — a
bad override (missing, non-numeric, out of range) falls back to `20` with a logged warning, same
defensive-parse pattern as `SUMMARY_BODY_TARGET_CHARS`. With the stock config that's up to
`15 × 2 =
30` picks on a day both `AGENT_HOUR_UTC` and `AGENT_HOUR_UTC_2` fire. Raising it increases
how many summarization slots the agent itself spends every run — see
[Self-healing failures](#self-healing-failures) below for the `DAILY_SUMMARY_LIMIT` budget
arithmetic this feeds into.

## Separate Hacker News selection

Hacker News (`news.ycombinator.com`) contributes more stories than the main feed's
`AGENT_DAILY_PICKS` budget can include, so HN candidates are selected separately. The main ranker
only considers non-HN sources, and every HN candidate is picked without an LLM ranking pass
(newest-first, after the normal pool dedupe and excluding titles that duplicate a main-feed pick),
up to **`AGENT_HN_DAILY_PICKS`** per run.

`AGENT_HN_DAILY_PICKS` is independent of `AGENT_DAILY_PICKS` ([vars] in `wrangler.toml`, shipped
default `10`, valid range `0`–`30`, code fallback `10` if unset/invalid, `0` disables the dedicated
HN selection). These articles have the `hn` tag, go through the same pipeline as the rest and appear
in the common feed. They are not posted by the Telegram drip.

The **Hacker News** button in the header is about a different site: it shows articles from The
Hacker News (`thehackernews.com`), which is also polled separately for the Telegram
[security stream](telegram.md#security-stream-the-hacker-news).

## Sources (`packages/api/sources.json`)

Fork-editable, not a `[vars]` setting — it's a small JSON array committed to the repo, since a list
of feed URLs isn't really a secret or a per-deployment credential. Eleven sources ship by default:
general tech (Hacker News, Ars Technica, The Verge, MIT Technology Review), AI/dev-focused (Simon
Willison, Cloudflare's blog), hardware/Linux (TechSpot, Phoronix, Linuxiac, ServeTheHome), and
security (The Hacker News, `thehackernews.com` — a distinct site and source `id` from the
pre-existing `"hn"`, which is Hacker News / `news.ycombinator.com`) — chosen for being established,
reputable outlets, not aggregators or SEO farms:

```json
[
  { "id": "hn", "type": "hackernews" },
  { "id": "arstechnica", "type": "rss", "url": "https://feeds.arstechnica.com/arstechnica/index" },
  { "id": "techspot", "type": "rss", "url": "https://www.techspot.com/backend.xml" },
  { "id": "phoronix", "type": "rss", "url": "https://www.phoronix.com/rss.php" }
]
```

- `id` — short slug, used to tag saved articles (`tags: [id]`) and in logs. Renaming an existing
  entry's `id` is safe; it just starts a fresh tag going forward.
- `type` — `"rss"` (RSS2 or Atom, auto-detected) or `"hackernews"` (Hacker News top stories via the
  public Firebase API — no `url` needed).
- `url` — required for `"rss"` sources.

Add, remove, or repoint entries freely; a feed that starts returning errors is logged and skipped
for that run, never breaks the others. There's no dedicated test-a-feed command — the quickest way
to check a new URL works is `POST /api/admin/agent/run` (see below) and watch the logs.

Candidates whose URL host is a known thin/mirror host — a Twitter/X mirror or link shortener
(`xcancel.com`, `nitter.net`, `twitter.com`, `x.com`, `t.co`) — are dropped in the pool-building
stage before ranking even sees them: those pages are link-posts, not articles, and yield ~0 chars of
real extractable text (see `agent-pool.ts`'s `THIN_HOST_DENYLIST`, extend it if a new thin host
shows up in practice). Most Hacker News stories link to real articles, so this rarely shrinks the
pool.

That static list isn't the only filter, though — the pool-building stage also consults a **learned**
blocklist in KV (see `thin-host-learning.ts`): any host that produces 2+
`'extraction: insufficient
text'` failures within a rolling 30-day window is filtered automatically,
no code change needed. This is populated both by fresh pipeline failures and by the 30-minute
self-healing sweep re-classifying older rows (see [Self-healing failures](#self-healing-failures)
below) — it only ever filters _agent_ candidates, never a manually/extension/Telegram-added article,
so a link you deliberately save is never silently blocked by what the agent has learned to avoid. As
of [Curated variety](#curated-variety-topic-quotas-priority-sources-blocklist-auto-learned-blocks)
below, NEW learning signals go to a separate, superseding KV mechanism (`autoblock.ts`) instead —
this older counter stays read-only (still consulted, still respected) during the transition, and its
entries age out naturally via their existing 30-day TTL; nothing writes a fresh `thinhost:` key
anymore.

**Multi-page articles.** Some sites split a review into numbered pages (servethehome.com,
phoronix.com). When a page has a `<link rel="next">` or a link titled "Next page" that points to the
same article path plus the next page number, `multi-page.ts` fetches that page through the same SSRF
guard and appends its text, up to 15 pages and the usual 30,000-character limit. Any other target,
such as the next post, is ignored. If a later page fails to load, the text collected so far is used
and `article_page_failed` is logged.

**Text that only a script reveals.** `extract.ts` also reads content that React streams in
`<div hidden id="S:…">` blocks and the first post of a Discourse topic, which the forum puts inside
`<noscript>`. Pages that load their text with a separate request still fail as `insufficient text`.

**PDFs.** A link to a PDF is recognized by its content, and `pdf.ts` reads the text with Workers AI
[Markdown Conversion](https://developers.cloudflare.com/workers-ai/features/markdown-conversion/)
(free of charge for PDFs, files up to 15 MB). GitHub `/blob/` links to a PDF load the file from
`raw.githubusercontent.com`. A scan without a text layer and any other binary file fail as
`insufficient text`, so the model never gets binary data.

The `'extraction: insufficient text'` floor itself is `MIN_EXTRACTED_CHARS` ([vars] in
`wrangler.toml`, default `300`, valid range `100`–`2000`) — below this many characters of extracted
`textContent`, `runArticlePipeline` refuses to summarize at all rather than send a near-empty page
to the LLM (which otherwise produces either a fabricated/hollow summary or an opaque downstream
failure). 300 isn't an arbitrary number: a 100-article sample of this instance's own stored
`full_text` lengths found zero articles below it, and the single shortest real article (330 chars)
was a legitimate, fully-extracted short-form quote — so the default already sits below genuine
short-but-valid content for this instance's source mix. A different fork with a different mix of
sources may want a different value; raise it only with evidence (a real distribution check) that
genuinely-thin extractions are slipping through, since raising it blindly risks rejecting short
bulletins/quotes as false positives.

**Non-article page filter.** A page can clear `MIN_EXTRACTED_CHARS` and still not be news — an
"About us"/legal/ad-info page whose own prose (privacy policy, advertising terms, "who we are")
reads long enough to pass the length guard, but only ever produces a hollow summary if it reaches
the LLM (the incident this fixes: a "content unavailable for processing" summary generated FROM a
publication's own About page). `article-classifier.ts`'s `classifyArticleContent` checks this
**right after** the `MIN_EXTRACTED_CHARS` guard and **before** any LLM call, specifically so a page
like this never spends a token — a pure regex heuristic, not a second model call asking the
summarizer to judge itself. It flags a page when either its title alone matches a known
about/legal-page pattern (`"About Us"`, `"Privacy Policy"`, `"Terms of Service"`, …), or its body
contains **3 or more distinct** boilerplate categories (privacy policy, terms, advertising, cookie
policy, newsletter signup, contact us, rights-reserved, editorial-team, "independent media"
self-positioning, "about us" phrasing) — requiring several distinct categories, not just several
hits, keeps this conservative against flagging a real article that mentions one of these concepts in
passing (e.g. a story about a company's privacy-policy violation). A page it rejects fails with
`'extraction: not a news article (...)'`, classified `permanent` (`not_news`) — same reasoning as
`insufficient_text`: retrying gets the same boilerplate every time, and repeat offenses from the
same host feed the auto-block learning below just like `insufficient_text`/`paywalled` do.

`classifyArticleContent` is a small **pluggable registry** (`CONTENT_FILTERS` in
`article-classifier.ts`), not a single hardcoded check — the boilerplate check above is one entry in
that registry; adding a new kind of non-article page is meant to be a single new entry, not a change
to `classifyArticleContent` itself, its call site in `pipeline.ts`, or `classify-failure.ts` (every
filter's hit is wrapped in the same `'extraction: not a news article (...)'` prefix, which already
maps to the single `not_news` reason). The second built-in entry, `ADVERTISEMENT_FILTER`, catches a
sponsored product-deal roundup ("39% off, was $49.99, now $30.39 — Buy Now") — real, well-formed
prose (so it never trips the boilerplate check), but promotional rather than journalism. It flags a
page whose body hits **2 or more** of: a discount percentage, a "was $X now $Y" price pattern, a
buy-now/promo-code call to action, a "deal of the day"-style banner phrase, or an
affiliate-commission disclosure — bilingual (English + Russian) since `sources.json` aggregates
non-English feeds too. As a second line of defense for whatever slips past this regex heuristic, the
summarization prompt itself (`summarize.ts`'s `buildSystemPrompt`) also asks the model to tag any
deal/promo content it does end up summarizing with a `deals` tag, so the owner can still filter it
out via the SPA's existing tag filter sidebar even on a false negative.

**Buying-guide / product-roundup filter.** A three-layer defense against shopping content that reads
as editorial ("Best robot lawn mowers of 2026", a multi-product comparison with a price table and a
"top pick") but isn't news — deliberately conservative, since ordinary single-product tech reviews
(a GPU review, a phone review) are exactly the kind of content `INTEREST_TOPICS` wants and must not
be caught by this. All three layers share the same signal set (`pipeline/buying-guide-signals.ts`):
≥3 price-shaped tokens (a proxy for "several products compared", not one product's own price),
ranking language ("best overall", "top pick", "лучший выбор"), a "Best X 2026"/"Top N"/"buying
guide"-shaped title, and a buy-now/check-price call to action — requiring **3 of these 4** signals
together before anything is blocked, so a single-product review mentioning one price and using
"best" loosely never trips it.

1. **Ranking prompt** (`ranking.ts`'s `buildRankSystemPrompt`) — a soft hard-rule asking the model
   to exclude buying-guide/roundup candidates from the ranked list in the first place, based only on
   title/snippet (no full text yet at this stage) — the cheapest layer, saves a fetch/extract/
   summarize cycle on the obvious cases.
2. **Pre-LLM, on the extracted page** (`article-classifier.ts`'s `classifyArticleContent`) — the
   authoritative deterministic gate, checked against the full extracted title+text right alongside
   the boilerplate/advertisement filters above. A hit fails the same way they do:
   `'extraction: not a news article (buying_guide signals: ...)'`, `permanent`/`not_news`.
3. **Post-summary, on the finished summary** (`pipeline.ts`, right after `runSummarizationForMode`,
   in both `runArticlePipeline` and `runResummarization`) — a safety net for whatever layer 2 missed
   on the raw page (e.g. ranking language that only became explicit once the model paraphrased it
   into `"лучший выбор"`), checked against `title_ru`/`tldr_ru`/`body_ru`/`bullets_ru`. Deliberately
   **not** folded into `validateSummary()`'s corrective-retry loop — regenerating the summary again
   wouldn't change the underlying article's nature, so a hit here goes straight to
   `'summarize: not a news article (buying_guide signals: ...)'` (its own `classify-failure.ts`
   permanent rule, same `not_news` key — no new SPA localization needed) instead of spending another
   LLM call on a retry that can't succeed.

**Descriptive fetch-blocked errors (`blocked`).** Some sites reject a plain server-side fetch
outright with HTTP 400 and a generic client-rendered "Error" page — verified against
`developer.meta.com`'s AI landing pages, which return this even to a real browser User-Agent; the
block is keyed on missing cookies/JS-execution/browser fingerprint, not the request headers, so no
header spoofing fixes it. Before CF-68 this fell through to `classifyFailure`'s `unknown` class and
the card showed the raw, unhelpful `internal: fetch: upstream responded 400`. It's now its own
`PermanentReasonKey` (`blocked`), shown as "источник заблокировал автоматический доступ (защита от
ботов)" / "the source blocked automated access (bot/anti-scraping protection)" — same un-retryable
reasoning as `paywalled`, just a distinct key so the owner isn't told a bot-blocked landing page is
a subscription paywall. Feeds the auto-block learning below, same as
`insufficient_text`/`paywalled`/ `not_news`.

**Published date (`published_at`).** The card shows the source's original publication date (falling
back to `added_at` — when the article entered this feed — when none is known; see
`resolveCardDateIso` on the web side), while feed **sections** (Today/Yesterday/Earlier) always
group by `added_at` regardless — the two are fully independent. `published_at` is populated two
ways: during extraction, for every add path (manual/extension/telegram/agent), the pipeline reads
the fetched page's own metadata — in order, JSON-LD `datePublished`,
`<meta
property="article:published_time">`, `<meta name="date">`, then the first `<time datetime>`
(preferring one inside an `<article>` region) — the first candidate that also passes a sanity check
wins (see `publishedDate.ts`'s `extractPublishedDate`/`normalizePublishedAt`: rejects anything more
than a day in the future or dated before 1990, storing `NULL` rather than a bogus value).
Separately, the agent path also writes the RSS candidate's own feed-reported date at insert time as
a fallback — for Hacker News specifically this is when the story was POSTED TO HN, not when the
linked article was published, so the page's own metadata (once extraction runs) always wins when
both exist.

**Backfill — `POST /api/admin/articles/backfill-published`** (Access-protected): re-fetches every
`'ready'`, non-archived article with `published_at_checked_at IS NULL` (i.e. never looked at by the
normal pipeline's extraction stage — every article going forward is stamped checked whether or not a
date was found, so this only ever touches pre-existing rows), 20 per call, returns
`{processed,
remaining, filled, notFound}`. Same synchronous-paginated pattern as the
embeddings/tag-normalize backfills — repeat until `remaining` is `0`. Respects
`ROBOTS_RESPECT`/robots.txt the same way the manual-add endpoint does (a disallowed host counts
toward `notFound`, never an error); a re-fetch failure (404, paywall, host gone) is logged and also
counted `notFound`, never fails the batch. **Existing rows saved before this feature shipped have no
`published_at` until this is run at least once** — same "the owner needs to call this after
deploying" story as the embeddings backfill above.

A candidate whose **title** starts with a known paywall marker is dropped the same way, before any
fetch is attempted — LWN prefixes subscriber-only article titles with `"[$]"` in its own RSS feed,
so this is a free, no-network signal (see `agent-pool.ts`'s `PAYWALL_TITLE_MARKERS`, an extendable
list for other sources with a similar convention). A paywalled URL that slips through anyway (no
title marker, but the fetch itself comes back `403`/`402`) is classified **permanent** by
`classifyFailure` — a paywall doesn't heal itself on retry, so an agent-picked row like this
auto-archives via the existing healing behavior, same as a 404/410.

The candidate pool (post-dedupe, pre-ranking) is capped at 160 (see `agent-pool.ts`'s `POOL_CAP`) —
raised from 120 when the source list grew to ten, so the wider set of feeds doesn't get truncated
before the ranking call even sees most of it.

**Pre-scrape dedup (before any LLM spend):** `buildCandidatePool` rejects a duplicate candidate in
three layers, cheapest first, so no ranking or summarization tokens are ever spent on one — (1)
exact URL/canonical-URL match (pool-internal and against every URL already saved), (2)
exact-normalized- title match (lowercased, punctuation/emoji stripped, whitespace collapsed — see
`title-similarity.ts`'s `normalizeTitleExact`), (3) title token-set Jaccard similarity `>= 0.6` (see
`titleSimilarity`, the same comparison function the story-level dedup below reuses). Layers 2 and 3
check both the other candidates already in this run's pool AND every article's title added to the DB
in the last 72 hours (`findRecentTitlesForDedup` in `db.ts`, capped at the most recent 300 rows for
cost) — a same-story duplicate from a different source, or a mirror/syndicated re-post under a new
URL, is dropped before it ever reaches the ranking call. Every drop logs
`pool_dedup_dropped
{candidateTitle, reason: 'url'|'title'|'jaccard', matchedId?}`, and the counts
by reason are folded into the agent run's own `pool` stage log
(`dedup_dropped`/`dedup_dropped_by_reason`).

Honest limitation: layers 1-3 are cheap string-only matching, not semantic — two differently-worded
headlines covering the same event that don't share enough tokens can still both pass through as
distinct candidates (e.g. "Company X Ships Feature Y" vs. "A New Way To Do Y Arrives"). A 4th,
embedding-based layer now runs last, after these three, when Vectorize is configured — see
[Semantic dedup & search](semantic-search.md) for the model, the live-measured threshold, and its
own honest best-effort caveat; it's still not a substitute for these cheap layers running first,
since it's the only one that costs a Workers AI call per candidate. The Jaccard threshold here
(`0.6`) is intentionally stricter than the post-pick story-dedup's `0.5` below — this stage runs
against the whole pool (100+ candidates), where a looser bar risks dropping genuinely distinct
stories that merely share a topic's common vocabulary; the post-pick stage runs on a small,
already-curated set of picks where being a bit more aggressive is safer.

## Ranking: diversity-aware, not just "newest/most relevant"

The primary ranking call asks the model for diverse, substantive stories across the owner's
interests. Production uses Clef Flash through the `AI` binding with Workers AI Standard Billing:
`ranking.ts` sends one bounded topic-or-skip choice question per candidate in batches of up to 20,
ranks non-skipped decisions by topic probability (or confidence), and then applies the same
deterministic selection rules as the Gateway-backed chat ranking path. Setting `RANK_MODEL` to a
chat model ID from the Cloudflare catalog switches back to that Gateway path. The selector applies
priority sources and topic quotas, then fills from the ranked list with up to two picks per source.
When this leaves open slots, the agent can make one more ranking request for candidates absent from
the first ranked list. The selector uses the usual limit first, then allows one extra approved story
per source at a time. It stops at the target or when there are no eligible stories left.

If both primary attempts fail, the existing recency fallback prioritizes one article from each
source before taking more from the same source.

**Story-level dedup.** Both model-based selection and the recency fallback compare titles using the
shared `titleSimilarity` function. It normalizes titles into token sets, and a Jaccard similarity of
at least `0.5` counts as a duplicate. Each candidate is checked against the titles already selected
in the current run and the article titles saved in the last 48 hours (`findRecentTitles` in
`db.ts`). The checks also apply when the selector increases the source cap.

## Curated variety (topic quotas, priority sources, blocklist, auto-learned blocks)

The prompt rules above only _encourage_ variety — on an AI-heavy news day, Linux/hardware/security
can still vanish from the picks entirely, and Hacker News (the one aggregator source) can drag in
arbitrary domains: mirrors, paywalls, junk. Three fork-editable JSON files, all sibling to
`sources.json`, add guaranteed variety and an absolute domain policy on top of the ranking call —
none of this costs an extra LLM call.

**`packages/api/curation.json`** — taste, not policy:

```json
{
  "topicVocabulary": [
    "ai",
    "hardware",
    "linux",
    "security",
    "programming",
    "science",
    "business",
    "other"
  ],
  "topicQuotas": { "linux": 1, "hardware": 1, "security": 1 },
  "prioritySources": ["phoronix", "thehackernews"],
  "preferredDomains": ["phoronix.com", "thehackernews.com"]
}
```

- **`topicQuotas`** — minimum picks per topic, filled from the model's own topic labels (see below).
  The sum must never exceed 50% of `AGENT_DAILY_PICKS`, so quotas can never crowd out general
  ranking entirely — validated at load (`validateTopicQuotas` in `curation.ts`): an over-budget sum
  logs a `curation_quota_sum_exceeded` warning and truncates by dropping the **last-listed** quotas
  until it fits (so `{linux:1, hardware:1, security:1}` — sum 3 — comfortably fits within 50% of the
  shipped `AGENT_DAILY_PICKS` of 15). A quota topic with fewer matching candidates than requested
  just takes what exists and logs `rank_quota_unfilled {topic, wanted, got}` — it never blocks the
  run or forces in an off-topic pick.
- **`prioritySources`** — source ids (from `sources.json`) that each get **at most one** guaranteed
  slot, but only if the model's own ranked list includes at least one candidate from that source at
  all (see below) — an id the model rejected outright is never forced in. An id not present in
  `sources.json` is dropped and logged (`curation_priority_source_unknown`) rather than silently
  never matching anything.
- **`preferredDomains`** — **advisory only**; see the precedence rules below. Never unblocks a
  blocked domain, and its only effect on an otherwise-unblocked domain is a small tie-break bonus in
  general fill.
- Empty values (`{}`/`[]`) reduce every rule above to a no-op — today's (pre-this-feature) ranking
  behavior exactly.

**`packages/api/blocklist.json`** — absolute, manual, in git:

```json
{
  "blockedDomains": ["wsj.com", "ft.com", "bloomberg.com", "nytimes.com", "medium.com"],
  "note": "Hard paywalls and open-publishing platforms — extraction yields nothing usable."
}
```

Matching is case-insensitive suffix-on-hostname-labels (`domainMatchesAny`/`hostMatchesDomain` in
`domain-block.ts`): `"example.com"` blocks `example.com`, `www.example.com`, and `blog.example.com`,
but never `notexample.com` (no label boundary) or `example.com.evil.net` (the blocked domain isn't a
suffix of that host's own labels, just a substring). Applied inside `buildCandidatePool`, **before**
ranking — a blocked candidate never reaches the LLM, so it costs nothing. An empty `blockedDomains`
array disables the layer entirely. Manual/extension/Telegram adds are **never** blocked (owner
intent always overrides) — `POST /api/admin/articles` still saves the article, but the `202`
response body carries `{warning: "blocked_domain"}` so you know it's likely to fail extraction
anyway.

**Precedence (blocks are absolute, the whitelist is advisory) — `resolveDomainPrecedence` in
`domain-block.ts`, a pure function, unit-tested against the full matrix:**

1. `blocklist.json` match → **blocked** (`layer: "config"`)
2. KV auto-learned block (see below) → **blocked** (`layer: "auto"`)
3. otherwise → allowed

`preferredDomains` is checked independently and **never overrides a block** — a domain that's both
preferred and blocked stays blocked, reported with `conflict: true` so you can see it and decide
deliberately (surfaced in `GET /api/admin/health-report`'s `curation.blocked.conflicts` and in
`GET /api/admin/curation/blocked`, below) rather than the whitelist silently winning. Its only real
effect is in general fill: a bounded tie-break that lets a preferred candidate move up **at most one
position** past an immediately-preceding non-preferred candidate — a genuine tie-break, not a
re-sort, so it can never jump a large rank gap.

**Ranking returns labeled candidates for selection in code.** The primary request asks for up to
`min(2 × AGENT_DAILY_PICKS, 24)` items, best first, with a candidate id and a topic. The parser
drops invalid and duplicate ids and uses `other` for unknown topics.

`selectPicks` takes up to `AGENT_DAILY_PICKS` articles in three passes.

1. Fill priority-source slots from the highest-ranked eligible candidates for those sources.
2. Fill topic quotas from candidates labeled with each topic.
3. Fill remaining slots from the ranked list, with the preferred-domain tie-break described above.

These passes cap each source at two articles and skip duplicate stories, including titles already
seen in the past 48 hours. When there are still open slots, the same passes consider additional
model-approved candidates. A final pass increases the source cap one article at a time, using only
approved candidates and keeping the existing story checks. The `rank_backfill` log records how many
candidates the model ranked and how many picks were added.

**Auto-learned blocks — KV only, structurally separate from the manual/git-committed policy above
(`autoblock.ts`).** Automation writes _only_ `autostat:<domain>`/`autoblock:<domain>` KV keys;
manual policy lives _only_ in the two JSON files above — disjoint key spaces and disjoint storage,
so neither can ever overwrite the other by construction (enforced as a standing regression test, see
`curation_isolation_test.ts`).

- Each pipeline failure classified by the existing `classifyFailure` (see
  [Self-healing failures](#self-healing-failures) below) scores its host: `insufficient_text`,
  `paywalled` (403/402), `not_news` (an About/legal/ ad-info page that isn't news — see "Non-article
  page filter" above), or `blocked` (400 — the source rejected the fetch outright, typically a
  bot-detection gate — see "Descriptive fetch-blocked errors" below) → **+1**; **transient**
  (5xx/timeouts) → **+0**, deliberately — an outage is evidence the upstream had a bad moment, not
  that the domain itself is unusable, and scoring it would eventually auto-block any
  flaky-but-otherwise-fine source given enough traffic.
- Score reaching **`AUTOBLOCK_THRESHOLD`** ([vars], default `3`) writes/refreshes
  `autoblock:<domain>` = `{firstSeen, score, lastReason}`, TTL **`AUTOBLOCK_TTL_DAYS`** ([vars],
  default `60`, refreshed on every new signal) — expiry is automatic rehabilitation, no manual
  cleanup needed for a domain that's since improved.
- **Supersedes** the older `thinhost:` learning mechanism (see the note in "Sources" above) — writes
  moved entirely to this new mechanism; the old counter's read side stays active (dual-read) so
  already-learned hosts keep being respected until their own TTL naturally expires, rather than a
  sudden mass "rehabilitation" the day this shipped.
- **Admin endpoints** (Access-protected, minimal — manual policy is a file edit now, no endpoint
  needed for it):
  - `GET /api/admin/curation/blocked` →
    `{config: [...], auto: [{domain, score, reason, firstSeen,
    expiresAt}], conflicts: [{domain, layer}]}`
    — same shape as `health-report`'s `curation.blocked`.
  - `DELETE /api/admin/curation/autoblock` `{domain}` → clears one false-positive immediately, no
    deploy needed; normalizes free-form input (lowercase, strips scheme/path/`www.`, rejects an
    invalid hostname with `400`). Clears **both** the `autoblock:` entry and its underlying
    `autostat:` counter — clearing only the block would let a single new signal instantly re-trigger
    it, defeating the point of manual relief.

`GET /api/admin/health-report`'s `curation` section folds all of this together: the same
`config`/`auto`/`conflicts` blocklist snapshot, plus per-source
`{picks, successes, failures,
autoblockScore}` (derived from agent-added rows' status and each
source's own domain) — one call for the whole curation picture, no separate lookups needed. Curation
is taste, not a signal: nothing in this feature ever auto-modifies `curation.json`/`blocklist.json`
— only the owner, editing the files in their fork, changes manual policy.

## Unreadable pages: the Hacker News discussion

Some pages the agent picks cannot be read: the site refuses the request (any 4xx answer), or the
page has less text than `MIN_EXTRACTED_CHARS`. If the page has a Hacker News discussion with at
least 20 comments, the summary is written from that discussion instead (`pipeline/discussion.ts`).
The TL;DR says so, the card footer links to the discussion, and `articles.discussion_url` stores its
address. Commenters are not named.

- The discussion is found by the page's address through the Algolia Hacker News search, so it works
  for articles from any source. Only articles the agent picked are looked up. A link saved by the
  owner is never sent to that service.
- An outage (5xx, timeout) does not use the discussion, because a later retry can read the page.
- A host whose article was summarized from a discussion gets no auto-block signal for it.
- Without a large enough discussion the article fails as before.

## Self-healing failures

Every 'failed' article is classified into one of four healing strategies the moment it fails (see
`classify-failure.ts`, shared between the API and SPA) — the classification is a small, explicit
vocabulary over this codebase's own error strings, not a generic parser:

- **transient** (llm timeouts, gateway/Anthropic 5xx, rate limits, dead-lettered queue messages,
  daily budget exhaustion) — worth retrying; the daily-budget case in particular always resolves
  itself the next day.
- **permanent** (insufficient extracted text, a 404/410 source, an SSRF-blocked url) — retrying
  can't help; the article is surfaced honestly with no Retry button (see the SPA's `ArticleCard`)
  instead of pretending a retry might work.
- **content** (a `validateSummary()` miss — see
  [Bullet repair](#bullet-repair-never-fail-a-summary-over-a-formatting-nit) below) — the retry is
  _informed_: the exact violation is fed back into the next attempt's prompt (`pipeline.ts`'s
  `priorViolations`), so it gets a higher cap than `unknown` below.
- **unknown** (anything else) — might pass on retry, might not; gets one lower-confidence attempt
  rather than the full transient/content budget.

A job on every 30-minute cron tick (part of the existing tick, no separate schedule to configure —
see `healing.ts`) retries transient/content/unknown failures automatically (capped at 2/3/1 attempts
respectively and never more than 5 retries in a single tick), and classifies any older 'failed' rows
that predate this feature. A **permanent** failure on an agent-picked article auto-archives itself
(the system chose it, so burying its own mistake is safe); the same failure on an article you added
yourself is never auto-archived — it stays in your feed, clearly marked, for you to delete or leave
as-is.

**Task 34 change:** a **content** failure that exhausts its heal cap (3 informed retries) and is
still failed now auto-archives too, but **only for agent-picked articles** — after three attempts,
each told exactly what was wrong, the model still isn't producing a valid summary, which is unlikely
to self-resolve without a prompt/threshold change; hiding the agent's own dead end is the same
judgment call as the pre-existing permanent+agent-picked rule above. This **supersedes** the earlier
"never auto-archive on `content`" rule, but only for `added_via: 'agent'` — an owner-added article
that exhausts the same cap is still never auto-archived; it stays visible as failed, for you to
delete or leave as-is, same as any other owner-added failure. Logged as `content_failure_archived`.

Archived articles are never touched by healing, and healing never bypasses the daily summarization
budget — a retried article goes through the exact same queue path (and the same budget check) as any
other pipeline run.

## Bullet repair (never fail a summary over a formatting nit)

History: earlier tasks tried to fix a recurring nit — a bullet that just restates the tldr instead
of adding a new fact — at the prompt level (a contrast rule + a BAD/GOOD example, then an informed
retry naming the exact bullet). It still recurs in production. Prompt-level enforcement of a
formatting nit isn't achievable with a probabilistic model, and failing an otherwise-correct summary
over it is disproportionate to the actual problem.

`validateSummary()` (`summarize.ts`) now repairs this deterministically, **before** validation ever
sees the bullets, with no extra LLM call: `repairDuplicateBullets` detects any bullet whose overlap
with the tldr crosses the existing heuristic threshold (`TLDR_OVERLAP_THRESHOLD = 0.8` — ≥80% of a
bullet's own non-trivial words literally present in the tldr text; unchanged from the pre-existing
duplicate-detection heuristic, just applied earlier in the pipeline) and drops it, keeping the
first-occurrence order of what's left. If the repaired count still meets the profile's `minBullets`,
the summary **passes** with the trimmed bullet list — logged as
`summary_repaired {field,
droppedIndexes, remaining}` — and that trimmed list is what actually gets
persisted/rendered. If dropping would leave fewer bullets than the minimum, repair gives up and
leaves the original bullets untouched; `validateBullets`'s existing duplicate-tldr check then
reports the violation exactly as before this task, still feeding the informed-retry path (which
still names the specific bullet and asks for a replacement fact). `bullets_ru` and `bullets_en` are
repaired **independently** — their counts may legitimately differ afterward (nothing downstream
indexes one language's bullets against the other's; `renderSummaryMarkdown` and the SPA's
`summaryFields.ts` are both already scoped to a single language at a time).

`validateSummary()` also drops malformed tags from a draft: a tag that mixes Latin and Cyrillic
letters (`comics м`) or repeats a summary field name (`lang_original`). It logs the counts as
`summary_tags_dropped`. The draft is rejected only if no usable tag is left. Tags added by hand are
not filtered this way.

**`DAILY_SUMMARY_LIMIT`** (default `120`) caps individual summary-model requests per UTC day.
Initial summaries, retries, fallback, faithfulness regeneration and on-demand English generation all
count. Ranking, judging and embeddings have separate usage. D1 reserves the initial Luna and Haiku
fallback slots together; a successful Luna response releases the unused fallback slot. A timed-out
request still counts because the provider may have processed it.

`GET /api/admin/health-report` exposes calls and in-flight reservations in `llm_calls`. Budget
exhaustion logs `pipeline_stage {stage: "budget", outcome: "exhausted"}`. Article rows rejected with
`daily-limit` are retried after the budget resets, without using up their heal attempts;
self-healing pauses while the budget is exhausted.

`GET /api/admin/health-report` (owner-only) returns a JSON snapshot of all this — failure counts by
class, total heal attempts by class, the current learned thin-host list, today's `llm_calls`
used/limit, a cheap proxy for "when did the agent last do anything", and (see
[Curated variety](#curated-variety-topic-quotas-priority-sources-blocklist-auto-learned-blocks)
above) a `curation` section with the blocklist/auto-block/conflict snapshot and per-source stats —
meant for curl/owner tooling, not a dedicated SPA page (yet).

## Interests (`INTEREST_TOPICS`)

One `[vars]` string — free text describing what you want surfaced, sent straight into the ranking
prompt:

```
INTEREST_TOPICS = "AI/LLMs and their engineering; computer hardware — CPUs, GPUs, NVIDIA/Intel/AMD, chips; Linux — kernel, distributions, open source ecosystem; software development and programming languages; Cloudflare and edge computing; security — vulnerabilities, breaches, exploits, threat research; notable science/tech news"
```

Edit it in `wrangler.toml` (or override locally via `.dev.vars`) to match your own taste — there's
no required format, just describe what you'd want picked.

## Schedule and manual trigger

Runs on `AGENT_HOUR_UTC` (default `5`) and, optionally, a second time on `AGENT_HOUR_UTC_2` (default
`17`) via the same 30-minute cron the Telegram drip publish job uses — see
[Drip publishing (cron)](telegram.md#drip-publishing-cron) above for the publish job's own
(always-on-every-tick) schedule. Each configured hour is idempotency-checked independently (see
`agent-run-tracker.ts`'s `hasRunAtHourToday`), so the twice-an-hour ticks never double-run a slot,
but a run at one hour never blocks the other. Clear either var to `""` to disable that run; clearing
both turns the agent off entirely. Two ways to run the agent on demand instead of waiting for the
clock:

- `POST /api/admin/agent/run` — Access-protected, returns `202` immediately and runs the job in the
  background.
- The Telegram `/scrape` command, if the bot is configured — replies "Запустил агента" immediately,
  same background job.

Re-running the same day is safe: candidates already saved (matched by URL) are excluded from the
pool, so nothing gets duplicated.

`GET /api/config` (public) also exposes `agent_hour_utc`/`agent_hour_utc_2` (the parsed
`AGENT_HOUR_UTC`/`AGENT_HOUR_UTC_2`, each `null` if that run is effectively disabled) and
`agent_daily_picks` — this is what powers the SPA's empty "Today" state: when today's section has
zero articles yet, it shows a live countdown to whichever configured hour comes next (computed
client-side from the visitor's own local clock) instead of just disappearing, and falls back to a
neutral "auto-picks are off" message when both hours are `null`.

**Pending-article UX (agent batch vs. an owner's own add):** a batch of freshly-scraped agent picks
used to appear as ten individual half-finished cards, each showing the raw English source title and
a spinner until summarization flipped it to the real (Russian/English) title — visually noisy, and a
jarring title flip once each one finished. Now the two capture paths render differently while
`status === 'pending'`:

- **Agent-added** (`added_via: 'agent'`): not rendered as an individual card at all. Instead, one
  aggregate indicator appears at the top of whichever section the batch's articles fall into
  (normally "Today"): "Preparing N fresh summaries… M of N ready", ticking down as each one
  finishes. It disappears once every agent article in that section has left `'pending'` (whether by
  finishing or failing) — see `lib/agentBatch.ts`'s `computeAgentBatchIndicator`. A failed
  agent-pending article is excluded from the indicator's count entirely (it was never "coming") and
  still renders as a normal failed card, same as any other failure. If the batch has started but
  nothing is ready yet, this indicator takes precedence over the empty-Today countdown above — see
  `shouldShowEmptyCountdown` for the exact rule.
- **Owner-added** (`manual` / `extension` / `telegram`): renders as a skeleton card — pulsing
  placeholder blocks, never the raw source title (so there's no title flip once it's ready) — with a
  "Processing…" caption, or the existing "taking a while / Check now" note if polling gives up.

Both the skeleton and the indicator share one shimmer CSS component, fully disabled under
`prefers-reduced-motion` (a static placeholder instead — see `lib/motion.ts` and the
`prefers-reduced-motion` blocks in `styles.css`). A card that finishes while visible (agent or
owner) gets a brief slide+fade-in on top of the existing "just became ready" highlight, also skipped
under reduced motion.
