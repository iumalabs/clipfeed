# ClipFeed Model Evaluation and Upgrade Plan

Status: implementation in progress. Haiku 5.5 is the reference model for new evaluation runs; do not
include older Haiku versions in future model comparisons.

## Epic goal

**Choose ClipFeed models based on quality and cost on real articles.** Use the latest Haiku 5.5 as
the summary and ranking reference, compare it with the other candidates below, and compare the
current fact-checking and article-selection models with Clef. Deliver a reproducible evaluation
suite, an HTML comparison report, and a decision for each model role.

Run evaluations outside the publishing queue. Search and embeddings are outside this epic.

## Story 1. Sample and label articles from Cloudflare D1

- Use the `articles` table in the `clipfeed` D1 database, bound as `DB`. After kickoff, run a
  bounded `SELECT` to choose articles using source, date, language, length, ingestion method,
  status, and verdict. Fetch `full_text` only for selected IDs. Use historical `summary_json` and
  `faithfulness_json` as review hints. Verify every gold label against the source text.
  [Article schema](../migrations/0001_init.sql) ·
  [Faithfulness schema](../migrations/0004_add_faithfulness.sql) · [D1 binding](../wrangler.toml)
- Start with five articles to validate the runner, then build a set of about 30 from varied sources.
  Include short news, long technical articles, and examples involving numbers, units, dates, and
  important qualifications. The current D1 inventory has 3,367 usable English articles and five
  usable non-English articles across Spanish, Chinese, Dutch, and German, with no Russian articles.
  Include the available non-English examples and record this language imbalance when interpreting
  results. If D1 contains saved text for disputed verdicts or archived articles, include some of
  those cases.
- Label 2–4 required facts and 2–3 claims per article for the judge, using `supported`,
  `unsupported`, or `contradicted`. Record source evidence for supported and contradicted claims.
  Reserve about 20 articles for development and 10 for final evaluation. Keep articles about the
  same event in the same split.
- Keep source text, full model responses, and labels in private working artifacts. Store schemas,
  instructions, synthetic fixtures, and aggregate results in the repository. Record article IDs,
  sampling time, and text hashes for reproducibility.

**Acceptance criteria.** The dataset snapshot is versioned. Every label can be traced to its source.
Each verdict class is represented, and the final evaluation split is fixed before tuning.

`deno task eval:models sample` reads D1 through the REST API. Set `CLOUDFLARE_ACCOUNT_ID`,
`CLIPFEED_D1_ID`, and `CLOUDFLARE_API_TOKEN` with `D1 Read` permission. By default, five articles
are saved to `.clipfeed-eval/dataset.json`. Use `--out` to choose a different path and `--size` to
increase the sample. Fill in `requiredFacts` and `claims` before the run, then assign `split` values
by article group for the final set. The loader checks each text hash. Git ignores the private
`.clipfeed-eval/` directory.

## Story 2. Build a reproducible Deno summary evaluation runner

The shared `iuma-eval-run/1` runner/format, the ClipFeed summary suite, the SlangBot entry suite
example, offline scoring/rerun and baseline comparison commands are documented in
[Reusable evaluation runner](evaluation-runner.md). Existing `eval:models` commands and version 1
report files remain supported.

| Model               | Evaluation ID                                   | Why compare it                                                                                                                                                                                    |
| ------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Haiku 5.5    | `anthropic/claude-haiku-5.5` through AI Gateway | Latest Haiku reference for new summary and ranking comparisons. [Cloudflare catalog](https://developers.cloudflare.com/ai/models/anthropic/claude-haiku-5.5/)                                     |
| GPT-6 Luna          | `openai/gpt-6-luna` through AI Gateway          | Candidate for low-cost, high-volume generation. [Cloudflare catalog](https://developers.cloudflare.com/ai/models/openai/gpt-6-luna/)                                                              |
| Gemma 4 26B         | `@cf/google/gemma-4-26b-a4b-it`                 | Cost-efficient model hosted on Workers AI. [Cloudflare catalog](https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/)                                                          |
| DeepSeek V4.1 Flash | `@cf/deepseek-ai/deepseek-v4.1-flash-1017`      | Workers AI candidate for long technical sources. Requires Workers Paid or AI Gateway credits. [Cloudflare catalog](https://developers.cloudflare.com/workers-ai/models/deepseek-v4.1-flash-1017/) |
| Kimi K3.1 Pro       | `moonshotai/kimi-k3.1-pro` through AI Gateway   | Compare a higher-cost candidate for summary completeness and accuracy. [Cloudflare catalog](https://developers.cloudflare.com/ai/models/moonshotai/kimi-k3.1-pro/)                                |

Terra can be an additional candidate for difficult cases if cheaper models show recurring errors.

- Add a dedicated evaluation command that accepts a dataset version, exact model IDs, and run
  parameters. Reuse ClipFeed prompts, JSON parsing, and validators. Use Anthropic Messages for
  Haiku, Responses API for Luna, Workers AI for Gemma and DeepSeek, and Chat Completions for Kimi.
  Test both generation paths: Russian summaries and English summaries on request.
- Run every model in the table on the same five D1 articles with shared criteria. Also exercise the
  standard ClipFeed adapters with their input limits and retries. Record the prompt version,
  generation parameters, returned model and provider, latency, attempts, and tokens. Mark cost as an
  estimate when the provider does not return actual billing data.
- Measure valid responses on the first attempt and after retries, required-fact coverage, material
  errors, and cost per accepted summary. Calculate the last metric as all attempt costs, including
  responses eventually rejected, divided by the number of accepted summaries. Blind model names for
  manual review of the first set. Estimate run size and cost before expanding the sample.

### HTML report

Create a standalone `report.html` after every run. It should open locally in a browser without a
server or network access. Show metrics and details in HTML. The Deno command should print the run
status and report path. A structured `report.json` should allow rebuilding the HTML without calling
the models again.

Set `CF_AI_GATEWAY_ID`, `CLOUDFLARE_ACCOUNT_ID`, and `CLOUDFLARE_API_TOKEN`. The token needs
`Workers AI Read` for inference, read access to AI Gateway settings and provider configurations, and
D1 read access for sampling commands. Before inference the runner checks that the Gateway is
authenticated, allows Unified Billing, bills Workers AI through Unified Billing, and has no stored
provider keys. The `report.json` file is sufficient to rebuild the HTML report.

```sh
deno task eval:models run --split pilot --out-dir .clipfeed-eval/pilot-run
deno task eval:models report --input .clipfeed-eval/pilot-run/report.json
```

Add manual reviews when rebuilding with `--reviews path/to/reviews.json`. The file contains records
with `articleId`, `modelId`, `language`, `coveredFactIndices` (zero-based indices), and `errors`
(material errors). The report derives fact coverage and errors from reviewed responses. Use
`--split holdout` to run the reserved evaluation set separately.

- **Model summary.** Show evaluated and skipped cases, valid-response rate, required-fact coverage,
  material errors, latency, and cost per accepted summary. Include the baseline, deltas against it,
  and separate results for Russian and English.
- **Article review.** Add filters for model, language, and error type. Let readers open an article,
  expand its source text, see gold facts, and compare model responses side by side. Show review
  notes, attempt counts, and any skip or failure reason beside each response.
- **Run parameters.** Show dataset and prompt versions, actual model and provider IDs, date,
  generation parameters, and cost calculation method. Render article text and model responses as
  text. Keep reports containing source text with the private dataset artifacts.

**Acceptance criteria.** One run creates an HTML report for the cases and models. Readers can move
from a metric to an individual response, find errors, and compare models on the same article. The
HTML can be rebuilt from saved results. Repeating a run on the same snapshot uses the same input.
Results are not written to articles or sent to the publishing queue. Fixtures cover response
parsing, metric calculation, and report generation. Standard CI commands do not call live models.

## Story 3. Compare Clef with the current fact-checking judge

- Send the same source-and-claim pairs to the current judge, `@cf/cloudflare/clef-flash`, and, if
  needed, `@cf/cloudflare/clef`. Compare all three verdict classes and separately check evidence
  sufficiency where the current pipeline requires it. Jev through AI Gateway can be added as another
  decision-model baseline.
- Run the labeled pilot with
  `deno task eval:models faithfulness-run --dataset .clipfeed-eval/pilot.json --split pilot --out-dir .clipfeed-eval/clef-faithfulness`.
  The runner compares the current judge, `@cf/cloudflare/clef-flash`, and `@cf/cloudflare/clef`
  through AI Gateway and writes `responses.json` plus `faithfulness-report.html`. Rebuild the report
  with
  `deno task eval:models faithfulness-report --input
  .clipfeed-eval/clef-faithfulness/responses.json`.
  The HTML includes gold evidence, model answers, Clef confidence, per-class metrics, latency, and
  disagreements. Source text and model responses remain in the Git-ignored private directory.
- Separately count missed contradictions, false rejections of correct claims, and the share of cases
  that would need escalation to the current judge when a candidate is uncertain. Choose a threshold
  on the development set, then evaluate it once on the holdout. Measure latency and cost, including
  any additional judge calls.

**Acceptance criteria.** The HTML report shows per-class differences, disputed examples, and their
potential effect on article archiving. Candidates with ambiguous results remain in a parallel run
without affecting publication.

The labeled development/holdout comparison is complete. A ten-article, read-only replay of recent
production D1 summaries and the aligned follow-up replay are also recorded in the results document.
Clef Flash is now the production source-verification judge (`FAITHFULNESS_JUDGE_MODEL` is
`@cf/cloudflare/clef-flash`), following the holdout, replay, and 72-claim follow-up. Repeat with
`deno task eval:models faithfulness-shadow --size 10 --days 30 --out-dir .clipfeed-eval/faithfulness-shadow-live`;
rebuild the HTML from saved responses with `deno task eval:models faithfulness-shadow-report`.

## Story 4. Evaluate Clef for article topics and relevance

- Collect at least three snapshots of candidate articles before ranking. Cloudflare D1 stores full
  text and selected articles. The complete candidate list is assembled from feeds on every run. To
  compare ranking, save a separate snapshot of the ranking input in a no-publish mode, including
  candidates that were not selected. Use D1 text when available. For candidates missing from D1, use
  the titles and descriptions already passed to ranking.
  [How the candidate list is assembled](../packages/api/src/agent/agent.ts)
- Label relevance and topic. Compare Haiku 5.5 and Clef variants on identical saved candidate lists
  with the same user interests and downstream source/topic/diversity selection rules. Record which
  production input filters were not applied to each snapshot. Measure relevant articles in the final
  top results, missed relevant articles, topic and source distribution, latency, and cost per
  complete batch, including the number of Clef calls.

**Acceptance criteria.** Ranking can be repeated from a saved snapshot. The HTML report shows final
lists side by side and explains disagreements. The results support a decision on whether a separate
Clef classification call is worthwhile.

The first private snapshot contains 99 fresh feed and Hacker News candidates. The
`eval:ranker:sample` task can still generate this feed-only data. It does not run the production
filters. Two production-filtered comparisons and the resulting decision to use Clef Flash are
recorded in
[model evaluation results](model-evaluation-results.md#second-production-filtered-ranker-pool-and-ranking-decision).

#### Capture a production-filtered pool

Use a local Wrangler session. In a private `.clipfeed-eval/ranker.wrangler.toml`, set
`main = "../scripts/model-eval/ranker-capture-worker.ts"`, an isolated Worker name, the project's
compatibility date, and the production ranking and filter `[vars]`: `INTEREST_TOPICS`,
`AGENT_DAILY_PICKS`, `ROBOTS_RESPECT`, `EMBEDDING_MODEL`, `SEMANTIC_DEDUP_MAX_CANDIDATES` and
`SEMANTIC_DEDUP_THRESHOLD` as configured. Copy the `DB` and `CACHE` bindings for the target
deployment and mark them `remote = true`. If it uses semantic dedup, also include its `AI` and
`VECTORS` bindings and mark Vectorize `remote = true`. Authenticate Wrangler for those bindings. Use
the same source, manual blocklist and curation files as the deployment.

```sh
deno run -A npm:wrangler dev --config .clipfeed-eval/ranker.wrangler.toml --ip 127.0.0.1
```

```sh
umask 077
curl --fail --silent --show-error --request POST http://127.0.0.1:8787/capture \
  --output .clipfeed-eval/pool-a.json
```

Stop the local Worker after capture. It reads D1 and KV, discards robots-cache writes, and can call
Workers AI and Vectorize for semantic dedup. It neither ranks nor publishes articles. Keep the
snapshot private: it contains the unselected candidates and recent titles used in story dedup.

#### Review and compare

```sh
deno task eval:models ranker-review --dataset .clipfeed-eval/pool-a.json \
  --out .clipfeed-eval/pool-a-review.html
deno task eval:models ranker-run --dataset .clipfeed-eval/pool-a.json \
  --out-dir .clipfeed-eval/ranker-pool-a
deno task eval:models ranker-report --input .clipfeed-eval/ranker-pool-a/report.json \
  --reviews .clipfeed-eval/pool-a-reviews.json
```

Open the blind review page, label all candidates and save its JSON export as `pool-a-reviews.json`
before opening the comparison report. `ranker-run` also generates a blind review page beside the
private results. The comparison separates successful Haiku 5.5 selections from the deterministic
fallback on the same pool. The Haiku 5.5 ranker runs with adaptive thinking disabled so the budget
goes to the JSON list. It starts at the production cap of 400 output tokens; a truncated response
gets one evaluation-only retry at 1,200. The comparison records the actual request count for every
route and reports latency, estimated cost, and selection differences per snapshot. Clef decisions
marked `skip` count toward response completeness and are excluded from the ranked list.

## Story 5. Decide and prepare a model rollout

- Compare candidates with the existing pipeline on the holdout set. Agree on acceptable quality
  changes and target savings before the run. For the first evaluation, manually review every new
  material factual error before considering a switch. Treat small-sample conclusions as preliminary
  and record the cases behind them.
- Record where each model runs and who bills for it. Compare Workers AI models and third-party
  models through AI Gateway Unified Billing under the same workload, including Workers AI free tier,
  credit fees, and retries.
- If a candidate wins, configure a model per role. For summaries, consider an AI Gateway alias after
  checking protocol compatibility. Configure a provider fallback in Gateway if appropriate. Keep
  retries for invalid summaries in the application pipeline and include them in its attempt limit.
- Verify the selected configuration on a limited share of new material. Track quality, errors,
  retries, latency, and spend using the same breakdowns as the evaluation. Record previous config
  values, rollback steps, and how to confirm processing is restored. If results are weak, close the
  story with a report explaining why rollout was deferred.

**Epic acceptance criteria.** Each model role has an HTML report section and a decision backed by
specific examples. For every accepted replacement, verify the normal path, fallback, and rollback.
If a candidate is rejected, preserve the results and dataset for the next comparison.

The decision record selects GPT-6 Luna with Llama 4 Scout fallback for summaries and Clef Flash for
source verification and article ranking. Production routing is recorded in `docs/architecture.md`;
see the decision table and evidence in
[model evaluation results](model-evaluation-results.md#model-decisions). New Haiku comparisons use
Haiku 5.5.

### Recent summary replay

Sample recent ready D1 articles, exclude previously evaluated article IDs, and review the saved text
before adding reference facts. If extraction saved navigation or other unrelated text, replace the
entry and record the exclusion before running inference. Run the same snapshot through Luna and
Haiku 5.5 with the default strict Russian prompt, production input cap, initial token budget, and
request timeout. Each model can retry once for validation. The command compares the proposed routes
on saved production inputs outside the publishing queue.

```sh
deno task eval:models sample --size 6 --recent-days 7 \
  --exclude .clipfeed-eval/pilot.json,.clipfeed-eval/summary-holdout-luna-v1.json \
  --out .clipfeed-eval/summary-replay-sample.json
deno task eval:models summary-replay --dataset .clipfeed-eval/summary-replay-sample.json \
  --out-dir .clipfeed-eval/summary-replay
deno task eval:models report --input .clipfeed-eval/summary-replay/report.json \
  --reviews .clipfeed-eval/summary-replay/reviews.json
```

Keep the snapshot, source text, replies and reviews in the ignored evaluation directory. Treat
usage-based costs as estimates and check actual Gateway usage during any live trial. A live shadow
trial must preserve the publishing route and record the candidate's success, retry rate and quality.

### Verify the Luna production rollout

GPT-6 Luna handles all RU and EN summaries, including redelivery, resummarization, and faithfulness
regeneration. Llama 4 Scout is the only fallback. Each model has a 60-second application deadline
across at most two calls. When only one slot remains, Luna runs once. Every attempted inference
counts against the UTC summary budget; a successful Luna response returns the unused fallback
reservation. Existing faithfulness and publishing checks still apply.

1. Verify that `CF_AI_GATEWAY_ID` names an authenticated Gateway with no stored provider keys,
   `byok_only=false`, and `workers_ai_billing_mode=unified`. Provider keys in requests or in
   [Gateway BYOK](https://developers.cloudflare.com/ai-gateway/features/unified-billing/#credential-precedence)
   take precedence over credits.
2. After the production CI deployment, verify the active Worker version and check successful Luna
   and Scout runs, including the fact-check verdict on fallback. Gateway logs have `app=clipfeed`
   and a `route` marker. Luna logs include `wholesale=true`, no `byok`, and `run`, `role` and
   `attempt` to match Worker `summary_route_attempt` events. Scout uses the native AI binding
   without Gateway options; verify its Standard Billing usage in Workers AI analytics and its slot
   in the D1 budget. Ranking, judging, embeddings and the evaluator still use the Unified Billing
   Gateway.
3. After confirming traffic has moved away from the old Gateway, remove the ClipFeed Anthropic
   provider configuration and any remaining app or CI secret used to pass that provider key. Keep
   Cloudflare authentication and deployment tokens. For a rollback, use a version or fix that still
   uses the new Gateway; the old BYOK path is no longer available after cleanup.

Work order: **1 → 2 → 3 and 4 → 5**. The first checkpoint is an HTML report in a browser for five D1
articles, comparing the baseline with all five candidates, plus a list of errors to add to the
labels.

## References

- [Cloudflare Decision Models](https://developers.cloudflare.com/workers-ai/concepts/decision-models/)
- [Cloudflare AI Gateway Model Aliases](https://developers.cloudflare.com/ai-gateway/features/routing/model-aliases/)
- [Cloudflare AI Gateway Evaluations](https://developers.cloudflare.com/ai-gateway/evaluations/set-up-evaluations/)
