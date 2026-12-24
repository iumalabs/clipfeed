# Model Evaluation Results

Status: the models in the table below are in production. The samples are small and no human has
independently reviewed the summaries, so the quality results remain preliminary.

## Model decisions

| Role                | Decision                                      | Evidence and next gate                                                                                                                                                                                                                                                                                                                     |
| ------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Summary generation  | Use GPT-6 Luna with Haiku 5.5 fallback.       | Holdout and ten-article replay favored Luna on quality, latency, and cost; the summary canary and production rollout evidence are recorded in this document and `docs/architecture.md`.                                                                                                                                                    |
| Source verification | Use Clef Flash.                               | Clef Flash won the development/holdout comparison (29/30 vs 28/30), aligned D1 replay (150/154 claim agreement, 0/20 gate changes), and the follow-up 72-claim comparison. `FAITHFULNESS_JUDGE_MODEL` is `@cf/cloudflare/clef-flash`.                                                                                                      |
| Article ranking     | Use Clef Flash.                               | On the 24-candidate production-filtered pool with blind human labels, Clef Flash reached 100% precision and topic agreement at $0.00034/batch and 2.35 s. GPT-6 Luna matched quality only with a 1200-token cap; Llama 4 Scout was slower, costlier, and had lower precision/topic agreement. `RANK_MODEL` is `@cf/cloudflare/clef-flash`. |
| Billing comparison  | Keep token-based estimates as an upper guide. | AI Gateway logged 12% to 16% less for Luna than the runner's catalog-rate estimate. See [Larger Luna sample](#larger-luna-sample). The logged cost has not been compared with an invoice.                                                                                                                                                  |

The model decisions above reflect the production routing currently recorded in `wrangler.toml` and
`docs/architecture.md`. Historical pilots below retain their original baseline labels where noted.

The summary-generation table below records the initial pilot, which used Haiku 4.5 as the
then-current production baseline. It is historical evidence only. New evaluation runs use Haiku 5.5
as the Haiku reference and no longer include Haiku 4.5.

## Summary generation

### GPT-6 Luna vs. DeepSeek V4.1 Flash

This December 12, 2026 UTC comparison used six recent, ready, non-archived D1 articles and the same
strict Russian summary prompt for both models. One sampled entry was replaced before inference
because its saved text was unrelated navigation. All six source articles were in English; one
exceeded the 24,000-character input cap. We fixed three reference facts per article before
inference, using only the text available to the models and the article title.

Both routes used the Workers AI binding through AI Gateway with payload collection disabled. The
model IDs were `openai/gpt-6-luna` (Responses) and `@cf/deepseek-ai/deepseek-v4.1-flash-1017`
(Workers AI chat). Both used low reasoning effort, an output budget of 4,096 tokens, a 60-second
request deadline, and at most one corrective retry after a validation failure. This is an offline
comparison; the production canary uses a different token budget and retry policy.

Cost estimates use reported tokens at the uncached
[GPT-6 Luna](https://developers.cloudflare.com/ai/models/openai/gpt-6-luna/) and
[Workers AI DeepSeek](https://developers.cloudflare.com/workers-ai/models/deepseek-v4.1-flash-1017/)
rates. They include failed validation attempts and exclude account-level discounts and allowances.

| Model               | First-pass valid | Valid with retry | Requests | Median case latency | Estimated cost per valid summary |
| ------------------- | ---------------: | ---------------: | -------: | ------------------: | -------------------------------: |
| GPT-6 Luna          |              5/6 |              5/6 |        7 |              5.45 s |                         $0.00114 |
| DeepSeek V4.1 Flash |              1/6 |              6/6 |       11 |             42.60 s |                         $0.00951 |

Every request completed. Luna's remaining failure had too many body paragraphs on the first attempt
and omitted the bullets on retry. DeepSeek's first attempts had four missing-field errors and one
too-short bullet; the corrective retry passed on all five. Gateway showed all seven Luna requests
with payload logging disabled and a total cost of $0.00524 ($0.00105 per valid summary). DeepSeek
request costs were unavailable in those logs, so its cost is a token estimate only.

One assistant reviewed all 11 valid outputs with model names masked. On the five paired articles,
both models covered all 15 reference facts; Luna made no material factual errors and DeepSeek made
two. DeepSeek also produced the only valid summary for the sixth article, covering two of its three
reference facts with one material error. The main differences were unsupported attribution or
causality and overstating what the source demonstrated.

Luna remains the preferred summary candidate for this configuration: it passed more often without
retry, took about one-eighth the median time, and cost about one-eighth as much per valid response
at catalog rates. DeepSeek recovered every format failure but required five retries and performed
worse in the paired factual review. The sample is small and reviewed by one assistant, so this does
not establish a production switch or fallback decision. The standalone HTML and raw data remain in
private evaluation artifacts.

### Canary smoke verification

The canary was exercised from an isolated local Worker using the remote AI binding and a synthetic
article. Luna passed the strict validator on its first call. With a synthetic Luna transport
failure, the real Haiku 5.5 call hit the initial token limit and passed after the budget increase.
With the share set to zero, the selector chose the control path.

AI Gateway returned log costs of $0.00032126 for the Luna call and $0.00209530 for the two Haiku
fallback calls in this smoke. The synthetic Luna failure did not send a billable request. The
account usage history returned HTTP 403 under the current Wrangler session. The Gateway log costs
and the smoke timings only describe the synthetic run. Live canary traffic and reconciliation with
account usage are tracked in #135.

The production configuration uses the `default` Gateway. A synthetic Worker smoke test with
`collectLog: false` produced a valid summary on the first Luna call. After a simulated Luna
transport failure, Haiku 5.5 also produced a valid summary on its first call. The two Gateway
entries retained the trial marker and reported costs of $0.00034385 and $0.00068340 respectively.
Both entries reported `collect_log_payload: false` and returned no request or response bodies.

### Recent D1 replay

Replay `d1-summary-recent-e204a454ebf6` used six ready articles added in the preceding seven days
with no article IDs from the pilot, development or holdout sets. One sampled entry was replaced
before inference because its saved text contained navigation instead of the article. The 13
reference facts were recorded before inference. The replay used the default strict Russian prompt, a
30,000-character input cap, the production initial budget of 2,266 tokens, a 60-second request
deadline, and at most one validation retry at the same budget.

| Model      | Valid first pass | Valid with retry | Median case latency | Estimated cost per valid summary |
| ---------- | ---------------: | ---------------: | ------------------: | -------------------------------: |
| GPT-6 Luna |              4/6 |              5/6 |             10.33 s |                         $0.00129 |
| Haiku 5.5  |              2/6 |              5/6 |             18.07 s |                         $0.00294 |

The assistant reviewed all ten valid summaries with model labels masked. On the four articles valid
for both models, Luna covered 7/8 reference facts and Haiku covered 6/8. Luna's failed case remained
structurally invalid after its retry. Both failed Haiku attempts used all 2,266 output tokens. The
production Anthropic adapter can increase the budget after a truncation, while this comparison held
the budget constant across attempts.

Replaying the saved responses with Haiku as a fallback after Luna's failure gives 6/6 valid
summaries, ten requests, and an estimated $0.00156 per valid summary. The slowest case would sum to
31.43 seconds at the observed request latencies. This result supports testing an actual fallback
before a live rollout. Gateway invoice attribution and a live parallel run are pending. The reviewed
HTML and JSON are in the private `.clipfeed-eval/luna-recent-replay-v1/` directory.

### Follow-up after funding AI Gateway

After the account added Unified Billing credits, GPT-6 Luna and Kimi K3.1 Pro ran on the same five
D1 articles, in Russian and English, with the original prompts and attempt limits. A separate short
request to Kimi returned HTTP 200. During the full Kimi pilot, one request completed in 101.5
seconds and the other nine hit the runner's 120-second deadline. Cost per valid Kimi summary remains
unknown because the timed-out requests returned no usage. The completed Kimi request had a catalog
estimate of $0.03319.

| Model               | Valid first pass | Valid with retry | Reviewed | Required facts covered | Material errors | Median case latency | Estimated cost per valid summary |
| ------------------- | ---------------: | ---------------: | -------: | ---------------------: | --------------: | ------------------: | -------------------------------: |
| Haiku 5.5           |             9/10 |            10/10 |    10/10 |                  25/30 |               4 |             12.84 s |                         $0.00158 |
| Gemma 4             |             8/10 |             8/10 |      8/8 |                  14/24 |               9 |             12.94 s |                         $0.00052 |
| DeepSeek V4.1 Flash |             6/10 |             9/10 |      9/9 |                  24/27 |               2 |             21.93 s |                         $0.00646 |
| GPT-6 Luna          |             7/10 |            10/10 |    10/10 |                  27/30 |               1 |              6.46 s |                         $0.00075 |
| Kimi K3.1 Pro       |             1/10 |             1/10 |      1/1 |                    3/3 |               0 |            120.00 s |                      Unavailable |

The assistant reviewed all 38 valid outputs against the source and the three required facts per
article. Each error count represents an individual factual error, and coverage counts cover only
summaries that passed validation. Independent review and measured invoice data are pending. Luna
needed three corrective retries and is the leading candidate for the next pilot. Kimi's completed
case is insufficient for a quality comparison.

The private results are in `.clipfeed-eval/cl114-reviewed/`. Rebuild the report from the combined
JSON and review file without model calls:

```sh
deno task eval:models report \
  --input .clipfeed-eval/cl114-reviewed/report.json \
  --reviews .clipfeed-eval/cl114-reviewed/reviews.json
```

Use `report --reruns path,path` to replace complete model batches on the same dataset and prompt.
Use `--models id,id` to select the models shown and `--out-json path` to save the combined run.

### Initial pilot

The five-article D1 pilot ran each candidate in Russian and English, for ten cases per model. The
report contains 60 cases across the six planned models. GPT-6 Luna and Kimi K3.1 Pro returned HTTP
402 for all 20 requests through the current AI Gateway configuration, so their quality and cost were
not measured.

| Model               | First-pass valid | Accepted after retries | Estimated cost per accepted summary |
| ------------------- | ---------------: | ---------------------: | ----------------------------------: |
| Claude Haiku 4.5    |             9/10 |                  10/10 |                            $0.00722 |
| Claude Haiku 5.5    |             9/10 |                  10/10 |                            $0.00158 |
| Gemma 4             |             8/10 |                   8/10 |                            $0.00052 |
| DeepSeek V4.1 Flash |             6/10 |                   9/10 |                            $0.00646 |
| GPT-6 Luna          |  0/10 (HTTP 402) |                   0/10 |                        Not measured |
| Kimi K3.1 Pro       |  0/10 (HTTP 402) |                   0/10 |                        Not measured |

Costs are application estimates from reported token usage and the prices configured in the
evaluation runner. They are not Cloudflare invoices. The report records attempts, accepted
summaries, manual reviews, and per-language results.

Haiku 5.5 is a promising cost candidate in this pilot, but ten cases are not enough for a production
decision. Gemma 4 was cheaper but accepted fewer English cases. DeepSeek needed more retries and its
estimated cost advantage was not consistent across languages. Keep the production configuration
until a larger, representative run confirms quality and actual billed cost.

The initial HTTP 402 responses did not identify the cause because that run stored only the status
code. A one-article diagnostic with the updated evaluator returned HTTP 402/code 2021 for Kimi, with
the safe category `payment_error`; GPT-6 Luna returned HTTP 402 without a structured error code. The
evaluator preserves numeric codes and a small allowlist of reason categories without storing
provider messages, which could contain request-specific details. Cloudflare documents code 2021 for
both provider payment errors on BYOK credentials and insufficient Unified Billing credits, so this
does not yet distinguish the cause. Check AI Gateway credits and provider access or configure
provider keys (BYOK). See
[AI Gateway troubleshooting](https://developers.cloudflare.com/ai-gateway/reference/troubleshooting/)
and [Unified Billing](https://developers.cloudflare.com/ai-gateway/features/unified-billing/).

## Source-verification judge

The current Llama judge, Clef Flash, and Clef were run on 45 development claims and 30 held-out
claims from private D1 snapshots. The expanded dataset contains 30 articles (5 pilot, 15
development, 10 holdout) and 90 labeled claims. Article text and labels remain in ignored local
artifacts; they are not committed to the repository.

| Model                   | Development | Holdout |
| ----------------------- | ----------: | ------: |
| Llama 3.3 70B (current) |       41/45 |   28/30 |
| Clef Flash              |       44/45 |   29/30 |
| Clef                    |       44/45 |   28/30 |

The holdout set is still small and contains an ambiguous temporal-policy item, so it does not
justify a production switch. Keep Llama as the production judge and run the Clef candidates offline
or in shadow mode. On development, replaying Llama as a fallback at confidence thresholds from 0.5
to 0.9 did not improve on direct Clef decisions; no confidence gate is recommended from this sample.

The expanded holdout predictions were generated without gold verdicts or evidence in the model
inputs. After inference, source adjudication changed the Roman telescope claim's gold label from
`unsupported` to `contradicted`; the saved predictions were scored again against that corrected
label, without rerunning inference. This post-run adjudication should be kept visible when
interpreting the holdout score.

All three models disagreed with one gold label about whether meeting GitHub's VIP qualification
threshold guarantees an invitation. Their answers cited the article's FAQ about the previous
eligibility criteria; the article says the new announcement does not specify whether its thresholds
guarantee an invitation. Keep the claim labeled `unsupported` and review this temporal distinction
before treating it as a stable benchmark item. Clef also classified an exomoon-composition claim as
contradicted where the source supports only `unsupported` because it describes a possibility without
confirming composition.

## Recent D1 shadow replay

A follow-up replay excluded records marked as remediated and required a complete one-to-one match
between saved summary claim indices and stored judge decisions. It also checked that the stored
article verdict agreed with those decisions. All 40 inference calls completed on 20 articles and 154
claims. The sample contained 19 production passes, one weak decision, and no failures.

| Shadow model | Claim agreement with stored Llama | Article verdict differences | Mean latency |
| ------------ | --------------------------------: | --------------------------: | -----------: |
| Clef Flash   |                           150/154 |                        0/20 |       0.65 s |
| Clef         |                           138/154 |                        3/20 |       0.95 s |

The aligned replay measures agreement on stored summaries. A live parallel run and human
adjudication of disagreements are still pending for #115. The first replay below did not check claim
alignment and its figures are retained for the historical record.

### First replay

On December 12, 2026, Clef Flash and Clef were run against ten recent Cloudflare D1 articles. The
runner read each saved summary, source text, and stored production Llama decisions, then sent the
same summary claims and up to 24,000 source characters to each Clef model through the `clipfeed` AI
Gateway. It made no D1 writes, remediation calls, archive decisions, or publication calls.

| Shadow model | Completed calls | Claim agreement with stored Llama | Article gate differences | Mean latency |
| ------------ | --------------: | --------------------------------: | -----------------------: | -----------: |
| Clef Flash   |           10/10 |                             73/75 |                     0/10 |       0.67 s |
| Clef         |           10/10 |                             68/75 |                     0/10 |       0.82 s |

Each model reported 28,758 input tokens across its ten calls. This is a recent-production replay,
not a live parallel pipeline deployment. Agreement with the stored Llama decisions is not a quality
score: Llama is a baseline, not a gold label, and the candidates were not independently adjudicated
for this replay. Neither Clef variant changed the article-level pass/weak/fail gate in this sample.
Review the per-claim disagreements in the private HTML report before considering any live shadow
deployment or production switch. The run did not return billable cost data.

The private report is
`.clipfeed-eval/faithfulness-shadow-2026-12-12/faithfulness-shadow-report.html`. Repeat the replay
with a Cloudflare API token that can read D1 and run Workers AI through the Gateway:

```sh
deno task eval:models faithfulness-shadow --size 10 --days 30 --out-dir .clipfeed-eval/faithfulness-shadow-live
```

Rebuild its standalone HTML without contacting D1 or calling any models:

```sh
deno task eval:models faithfulness-shadow-report --input .clipfeed-eval/faithfulness-shadow-live/responses.json
```

### Planted-error check

During the summary rollout, the previous Llama judge passed a Llama 4 Scout summary that manual
review found factually wrong. That output was not kept, so it could not be replayed. On December 23,
2026, Clef Flash was checked on planted errors instead, using the production judge function and four
articles from the recent D1 replay.

An assistant wrote 25 pairs of Russian claims from the source texts. Each pair had a correct claim
and a claim with one error: a changed number, date or name, a reversed or overstated statement, a
wrong cause or attribution, or an invented fact. The two claims of a pair were judged in separate
calls.

| Claims    | Judged correctly | Details                                           |
| --------- | ---------------: | ------------------------------------------------- |
| Erroneous |            24/25 | 17 `contradicted`, 7 `unsupported`, 1 `supported` |
| Correct   |            25/25 | all `supported`                                   |

The missed error named the wrong provider for a figure given in a table that text extraction had
flattened into one line.

A `contradicted` claim fails the article. An `unsupported` one counts only towards a ratio, so a
single invented fact among otherwise supported claims can still be published. The claims were short
and written for this check by one author, so the result does not replace a review of real summaries.

## Summary schema and fallback replay

On December 23, 2026, the fallback was replayed on articles whose production run had reached it.
Llama 4 Scout had timed out on 29 of 33 calls from December 21 to 23. The replay used the production
prompt, validation, retry and 60-second deadline. The Clef Flash judge checked every valid summary.

| Model and request         | Articles | Valid first pass | Valid with retry | Median latency | Estimated cost per article |
| ------------------------- | -------: | ---------------: | ---------------: | -------------: | -------------------------: |
| GPT-6 Luna, prompt only   |       12 |             4/12 |             6/12 |        15.33 s |                   $0.00124 |
| GPT-6 Luna, strict schema |       24 |            24/24 |            24/24 |         6.65 s |                   $0.00075 |
| Haiku 5.5, low effort     |       12 |            11/12 |            12/12 |         7.12 s |                   $0.00111 |
| Haiku 5.5, thinking off   |       12 |             9/12 |            12/12 |         7.08 s |                   $0.00129 |

The three 12-article rows used the same articles, and the schema row adds 12 more. The articles were
selected because Luna had failed on them, so the prompt-only row understates its usual pass rate.
Without a schema, Luna mostly wrote 3 to 7 body paragraphs instead of 2 or left out `bullets_ru`.

The judge passed every valid summary except one schema summary. It marked a figure that the source
states as contradicted, which is a false alarm. Three Haiku summaries were also read against their
sources: the facts matched, with one garbled Russian word. This was not an independent review.

## Article ranker pilot

One private fresh-source snapshot (99 candidates, 15 target picks) was run on December 11, 2026.
Haiku 5.5 used the production ranking prompt and fallback path. Clef decisions used the same
downstream source/topic/diversity selection rules. This snapshot does not include the production D1,
blocklist, robots, title/Jaccard, or semantic-dedup filters.

| Route                  | Selected | Requests | Latency | Input tokens | Estimated cost |
| ---------------------- | -------: | -------: | ------: | -----------: | -------------: |
| Haiku 5.5 reference    |        0 |        2 |  6.17 s |       23,890 |       $0.00279 |
| Deterministic fallback |       15 |        0 |     n/a |            0 |              0 |
| Clef 2                 |       14 |        5 |  3.62 s |       38,206 |       $0.00917 |
| Clef                   |       15 |        5 |  6.59 s |       38,206 |       $0.00917 |
| Clef Flash             |       14 |        5 |  3.46 s |       38,206 |       $0.00145 |

Haiku 5.5 hit the production 400-token output limit on both attempts, so the existing fallback
selected 15 candidates. Each Clef route sent five requests (99 candidates in batches of up to 20);
the pilot JSON reported one attempt per model. Clef cost uses the catalog input-token price and
excludes output pricing; Haiku cost is estimated from reported usage. These estimates are not
invoices. No relevance/topic labels have been reviewed, so this run does not measure precision,
recall, or topic agreement. It is one snapshot, not enough for a model decision; collect at least
two more snapshots with production filters. Label the new snapshots blind before opening the
comparison reports.

The private snapshot and outputs are ignored by Git. Rebuild the standalone HTML with:

```sh
deno task eval:models ranker-report --input .clipfeed-eval/ranker-haiku-5.5/report.json --out .clipfeed-eval/ranker-haiku-5.5/report.html
```

### First production-filtered ranker pool

On December 12, 2026 UTC, a local `cf dev` session captured 18 candidates using the agent pool
builder and the deployed D1, KV, Workers AI, and Vectorize bindings. The Verge and Tom's Hardware
feeds were unavailable. A single assistant reviewer used titles and available snippets without
seeing model picks: 11 candidates were relevant, two were not relevant, and five were uncertain.

Haiku reached its output cap with adaptive thinking on, both at 400 and at 1,200 tokens. With
thinking off, Haiku returned a valid ranking on the first request in one run and on the retry in the
complete run below. Clef Flash had one request failure in a separate run on the same pool. The table
describes one complete run via the Workers AI binding and AI Gateway; the earlier attempts are
retained in separate private artifacts.

| Route                    | Picks | Relevant / definitively labeled picks | Relevant found / 11 | Topic matches | Requests | Latency | Estimated cost |
| ------------------------ | ----: | ------------------------------------: | ------------------: | ------------: | -------: | ------: | -------------: |
| Haiku 5.5 (thinking off) |     6 |                                   5/6 |                5/11 |           3/5 |        2 |  4.57 s |       $0.00072 |
| Deterministic fallback   |    15 |                                  9/11 |                9/11 |           n/a |        0 |  0.01 s |              0 |
| Clef 2                   |     5 |                                   5/5 |                5/11 |           3/5 |        1 |  0.71 s |       $0.00154 |
| Clef                     |     5 |                                   5/5 |                5/11 |           4/5 |        1 |  1.25 s |       $0.00154 |
| Clef Flash               |     5 |                                   5/5 |                5/11 |           3/5 |        1 |  0.81 s |       $0.00024 |

All Clef calls fit in one request on this small pool. Uncertain candidates are excluded from the
quality denominators. The fallback found more relevant stories but selected more candidates as well.

### Second production-filtered ranker pool and ranking decision

On December 14, 2026 UTC, a local `cf dev` session captured 24 candidates with the production agent
pool builder and configured bindings. A blind review labeled all 24 candidates: 15 relevant, 6 not
relevant, and 3 uncertain (21 definitive labels), with one reviewer. Source inputs, labels, and
selections remain private in `.clipfeed-eval/cl116-capture/`.

| Route                                 | Picks | Requests | Latency | Estimated cost / batch | Precision   | Recall      | Topic agreement |
| ------------------------------------- | ----: | -------: | ------: | ---------------------: | ----------- | ----------- | --------------- |
| Clef Flash                            |     5 |        2 |  2.35 s |               $0.00034 | 3/3 (100%)  | 3/15 (20%)  | 3/3 (100%)      |
| GPT-6 Luna (production 400-token cap) |     0 |        2 |  9.38 s |               $0.00073 | n/a         | n/a         | n/a             |
| GPT-6 Luna (test cap 1200)            |     4 |        1 |  3.81 s |               $0.00037 | 3/3 (100%)  | 3/15 (20%)  | 3/3 (100%)      |
| Llama 4 Scout                         |     6 |        1 |  8.50 s |               $0.00071 | 4/5 (80%)   | 4/15 (27%)  | 1/4 (25%)       |
| Haiku 4.5 (previous production model) |     5 |        1 |  3.90 s |               $0.00313 | 2/3 (67%)   | 2/15 (13%)  | 2/2 (100%)      |
| Deterministic fallback                |    15 |        0 |    0 ms |               $0.00000 | 10/14 (71%) | 10/15 (67%) | n/a             |

Clef Flash is selected for article ranking: it had the lowest batch cost and latency, 100% precision
and topic agreement on the reviewed picks, and required no output-token budget change. GPT-6 Luna
matched Clef Flash with a test cap of 1200 tokens, but at the production 400-token cap both attempts
were truncated and it fell back; using it would require changing the ranker's output budget. Llama 4
Scout found more relevant picks (4/15 vs 3/15) but selected one not-relevant candidate, matched only
1/4 topics, was slower, and cost about twice as much per batch. The production `RANK_MODEL` is now
`@cf/cloudflare/clef-flash`. The sample is one 24-candidate pool with one reviewer, so future
comparisons should continue to add independent production-filtered pools.

## Larger Luna sample

On December 24, 2026, GPT-6 Luna summarized 40 production articles that no earlier evaluation had
used. The run called the production summary function with the strict schema, at most two attempts
and the 60-second deadline. Haiku was disabled, so every result is Luna's own.

The articles were drawn with a fixed random seed from agent-added, ready articles saved from
December 10 to 23, with at most three per site. They came from 30 sites, were all in English, and
had 331 to 30,000 characters of saved text. Articles that failed in production were not in the pool,
which may favor Luna slightly.

| Measure                            |   Result |
| ---------------------------------- | -------: |
| Valid first pass                   |    36/40 |
| Valid with retry                   |    40/40 |
| Requests                           |       44 |
| Median latency                     |   6.79 s |
| Slowest article                    |  18.13 s |
| Cost per article, token estimate   | $0.00080 |
| Cost per article, AI Gateway logs  | $0.00071 |
| Passed the Clef Flash source check |    38/40 |

Three first attempts failed validation and one hit the token limit. All four passed on the second
attempt.

The assistant compared both judge failures with their sources. The three claims marked as
contradicted are all stated in the saved text, so both failures are false alarms. The assistant then
read ten summaries, picked at random from those with no judge flags and 1,000 to 7,000 characters of
source text. Eight had no factual problem. One swapped who passed a shortlist to whom, and one
rendered "up to 30% less memory" as a phrase that can be read as "down to 30%". The judge missed
both. This was not an independent review.

Two of the 40 summaries said that the article gave no details. The saved text of those pages lacked
the main paragraph, which is an extraction problem and not a Luna error.

### Production since the strict schema

Version 1.7.0 introduced the strict schema and the Haiku fallback on December 23 at 20:03 UTC. By
09:38 UTC on December 24, production had generated 48 summaries: 46 on Luna's first attempt, one on
its second, and one through Haiku after a failed Luna request. One of 49 Luna requests returned an
invalid draft. In the logs kept from December 19 to 23, 110 of 251 did.

### Logged cost

| Luna requests                  | Requests | Token estimate | AI Gateway logs | Difference |
| ------------------------------ | -------: | -------------: | --------------: | ---------: |
| This evaluation                |       44 |       $0.03219 |        $0.02821 |       -12% |
| Production, December 23 and 24 |       88 |       $0.06587 |        $0.05503 |       -16% |

The estimate uses catalog rates without any discount. The reason for the difference was not checked.

## Next steps

1. Adjudicate the two highlighted holdout items and collect another independently labeled holdout
   sample. This needs a human reviewer. Do not use holdout examples to tune prompts or thresholds.
2. Have a human review a sample of Luna summaries for factual errors that the Clef Flash judge
   misses, such as swapped roles.
3. Compare the AI Gateway logs with a Cloudflare invoice.

Kimi K3.1 Pro is no longer a candidate. It missed the request deadline in nine of ten cases, and
Haiku 5.5 now covers the fallback.
