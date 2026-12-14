# Semantic dedup & search

One piece of infrastructure — a Cloudflare Vectorize index — backs two separate features: catching
paraphrased duplicate stories the string-only dedup layers above miss, and "ask your feed" semantic
search over everything you've saved.

**Model choice.** `@cf/baai/bge-m3` via Workers AI (free tier) — 1024 output dimensions, cosine
metric, and multilingual (100+ languages, explicitly including Russian and English). It's the model
this task's spec named directly, and it turned out to be available, so no fallback model was needed.
One embedding per article, built from **Russian only** —
`title_ru + "\n" + tldr_ru + "\n" + bullets_ru` (see `buildEmbeddingText` in `embeddings.ts`). This
feature originally embedded EN instead; Task 35 flipped both this and `faithfulness.ts`'s claim
check from EN to RU for the same reason — RU-only became the default summary output, so a fresh
article no longer carries `_en` fields at all until (if ever) the owner triggers the lazy EN
translation, making RU the one field every article is actually guaranteed to have. bge-m3's declared
multilingual support (100+ languages, including RU/EN) still keeps every article in one shared
vector space regardless of `lang_original` — the same invariant this choice always protected, just
anchored on RU instead of EN. One caveat the flip carries: `SEMANTIC_DEDUP_THRESHOLD` below was
originally tuned against EN embeddings; RU embeddings may cluster at a slightly different similarity
scale, so it's worth re-tuning against live data if dedup/search quality looks off. Truncated to a
conservative 1800 characters before embedding: Cloudflare's own docs disagree with each other on
bge-m3's practical input limit (one table says ~512 tokens, the model's own page says a 60,000-token
context window), and there's no tokenizer available at the edge to count exactly, so this errs
toward truncating a little early rather than risking the API's own behavior on an oversized request.

**Live-measured threshold.** The task that added this asked for a live sanity check against a real
same-story pair already in production: two independently-written articles about the Kimi K3/Qwen 3.8
model launches — the same pair that motivated the post-pick story-dedup in
[Daily scraping agent](scraping-agent.md) above — one framed as "this threatens Anthropic's business
model," the other as "this is a US vs. China AI story," sharing almost no vocabulary. Embedding both
(via `env.AI` directly, bypassing Vectorize — see the note on local dev below) and computing cosine
similarity gave **0.835**. The task's own starting default (`0.86`) would have missed this exact
pair entirely — its own launch announcement. `SEMANTIC_DEDUP_THRESHOLD` now defaults to **`0.82`**,
a small margin below the measured score so this specific pair is actually caught, while staying well
above where genuinely unrelated stories are expected to sit. This is one real calibration point, not
a statistically validated threshold — see the honest caveat at the end of this section.

**Embedding stage.** After a summary is stored (`status = 'ready'`), the pipeline computes and
upserts one embedding per article, tagged with metadata
`{added_at, source, added_via,
lang_original}` (see `runEmbedStage` in `pipeline.ts`). A
`embedded_at` marker column (migration `0005`) makes this idempotent and drives the backfill below.
Embed failures **never** fail the article — they're logged and left for a later backfill, same as
this task's spec required. Deleting an article also deletes its vector
(`DELETE /api/admin/articles/:id`) — no orphans.

**Semantic dedup layer (`agent-pool.ts`).** Runs **last**, after the three cheap string layers in
[Daily scraping agent](scraping-agent.md) above, and only on the candidates that survived them —
embedding every candidate costs a Workers AI call, so this is capped at
`SEMANTIC_DEDUP_MAX_CANDIDATES` (default `40`) per agent run, newest-first. For each: query
Vectorize (`topK=3`, filtered to `added_at` within the last 72 hours) for a same-story match against
already-saved articles, **and** compare pairwise against every other candidate's freshly-computed
embedding still in this same batch (catches two picks about the same story in one run, before either
is even saved). Either match `>=
SEMANTIC_DEDUP_THRESHOLD` drops the candidate, logging
`pool_dedup_dropped {reason: 'semantic',
score, matchedId?}`. An embed or Vectorize-query failure
for one candidate fails **open** (the candidate is kept, not dropped) — a transient infrastructure
hiccup is not evidence of duplication.

**Search — `GET /api/search?q=...&limit=20`** (public, same as the rest of the feed) embeds the
query, queries Vectorize, and hydrates matching rows from D1 in score order. `GET
/api/admin/search`
is the owner-mode equivalent (real `error` field included, same as `/api/admin/articles` vs.
`/api/articles`). Both fall back to the pre-existing title/summary `LIKE` search — same rows,
`score: 0` — whenever Vectorize isn't configured or a call to it fails; a caller never sees a 500
just because semantic search couldn't run. The public endpoint is rate-limited
(`SEARCH_RATE_PER_MIN`, default `30`, a KV counter shared across all callers) since each query costs
a Workers AI call — over the limit returns `429 {error: "rate_limited"}` with the SPA showing
localized copy for it. In the SPA, once the search box has a query, a small toggle appears — **по
словам** (keyword, the default, today's `LIKE` behavior) / **по смыслу** (semantic) — and the choice
persists in `localStorage`. Deliberately no visible relevance score anywhere; ordering alone carries
the ranking.

**Adaptive score threshold by query length (Task 43).** `SEARCH_MIN_SCORE` (default `0.5`) is a
fixed cosine floor, but article embeddings are built from title + tldr + bullets (hundreds of
characters — see `buildEmbeddingText` above), so a one- or two-word query produces a much shorter
vector whose cosine similarity against that long text is mathematically lower even for a perfect
topical match — live numbers against the owner's real corpus confirmed this: single-word queries for
an article actually about undersea cables ("кабели", "кабель") scored only 0.490–0.497, just under
the 0.5 floor, while an unrelated single-word query topped out at 0.390 — a genuine match and noise
are ~0.10 apart, comfortable room for a per-length floor. `adaptiveMinScore` in `search.ts` now
discounts the base by `0.05` for a 1-word query and `0.02` for 2 words, and uses the base unchanged
for 3+ words; `SEARCH_MIN_SCORE` stays the one tunable var an owner adjusts, since every discount is
taken off of it. A neutral query-expansion template ("новости про {query}") was also tried for short
queries: it raised one test query's score but lowered another's, so — per this task's own bar of
"keep it only if it demonstrably helps" — it was **not** adopted.

**Keyword search stemming (Task 43).** Query terms for `GET /api/articles?q=...` /
`GET /api/admin/articles?q=...` (and the keyword fallback inside semantic search above) are run
through a compact Russian stemmer (`ru-stemmer.ts`, the classic Porter/Snowball algorithm for
Russian) before becoming a `LIKE` pattern — so a query for "кабели" also matches an article that
only contains "кабеля"/"кабелей"/"кабелем", instead of missing it on a literal-substring
technicality. Guarded against over-stemming: a term is never reduced below 4 characters (if stemming
would produce something shorter, the original term is used as-is instead). Latin/other non-Cyrillic
terms are only lowercased, never stemmed — English stemming isn't attempted, since it would mangle
product names ("Windows", "Gemini") that need an exact match. An empty result set shows a hint to
try the other search mode; a keyword search with a non-empty query that comes back completely empty
automatically retries once in semantic mode in the background, and if that finds anything, the
results are shown under a "no keyword matches — here's what's similar by meaning" heading with the
mode toggle flipped to reflect it — never retried more than once for the same query.

**Keyword search semantics (`GET /api/articles?q=...` / `GET /api/admin/articles?q=...`) —
AND-of-terms.** The query is whitespace-tokenized into individual terms (repeated/leading/trailing
whitespace collapses to nothing); every (stemmed) term must appear **somewhere** across `title`,
`summary_ru`, and `summary_en` combined (not necessarily the same field, not necessarily as a
contiguous phrase) for an article to match — a query matching only one of several terms excludes
that row. Capped at 6 terms; extra terms beyond that are dropped rather than erroring. Each term is
truncated to a safe UTF-8 byte length before being turned into a `LIKE` pattern, and a literal
`%`/`_` in a term is escaped (`ESCAPE '\'`) so it matches literally instead of acting as a SQL
wildcard. This fixes a live incident: a multi-word query longer than ~48 bytes previously 500'd with
`D1_ERROR: LIKE or GLOB
pattern too complex` — D1/SQLite's default `LIKE` pattern-length limit is
**50 bytes, not characters** (confirmed empirically; a 50-character Cyrillic term is ~100 bytes and
would still overflow a naive character-based cap), so tokenizing into short per-term patterns keeps
every generated pattern comfortably under that limit regardless of how long the overall query is.

**Backfill — `POST /api/admin/embeddings/backfill`** (Access-protected): embeds every `'ready'`,
non-archived article with `embedded_at IS NULL`, 20 per call, returns `{processed, remaining}`. Same
synchronous-paginated pattern as this repo's other one-shot admin jobs (e.g. tag normalization) —
the caller repeats the call until `remaining` is `0`. Idempotent; safe to run anytime, including
repeatedly. **Existing rows saved before this feature shipped have no embedding until this is run at
least once** — the owner needs to call this after deploying, the same way the tag-normalize backfill
needed a manual run after its own fix shipped.

**Graceful degradation.** Everything above degrades to "acts like Vectorize doesn't exist" rather
than crashing: a fork that hasn't run `deno task setup` yet has no `VECTORS` binding at all
(`undefined`), and dedup/search both fall back to their string-only/`LIKE` equivalents
automatically. Less obviously: **`wrangler dev` has no local Vectorize emulation whatsoever** —
`env.VECTORS` there is a _present but non-functional_ proxy that throws `"needs to be run remotely"`
on every single method call, a materially different failure mode from a genuinely missing binding,
and one this task had to specifically account for (`embeddings.ts`'s
`upsertArticleEmbedding`/`deleteArticleEmbedding` swallow this; `queryRelatedEmbeddings`
deliberately does not, so its callers — `search.ts`, `agent-pool.ts` — can fall back properly
instead of silently returning zero results). `env.AI`, by contrast, always works locally too
(Workers AI bindings proxy to the real remote API even in local dev) — which is how the live
threshold measurement above was taken without ever touching Vectorize.

**Honest limitation.** This is best-effort, same as every other dedup/matching layer in this repo: a
cosine-similarity threshold necessarily trades false positives (two distinct stories dropped as
"duplicates") against misses (a real duplicate scoring just under the bar). The 0.82 default is
calibrated against exactly one real pair — there was no negative example (a genuinely unrelated
article pair) measured alongside it, so there's no confirmed floor below which false positives start
appearing. If your own feed's dedup behavior looks off in either direction,
`SEMANTIC_DEDUP_THRESHOLD` is a `[vars]` override, no code change needed.
