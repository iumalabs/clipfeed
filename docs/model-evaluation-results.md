# Model Evaluation Results

Status: preliminary. No production model change is recommended from these small samples.

## Model decisions

| Role                | Decision                                                                                       | Evidence and next gate                                                                                                                                                                                                               |
| ------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Summary generation  | Defer a production route change. Use Haiku 5.5 as the only Haiku reference in new evaluations. | The first pilot covered ten cases per model. Quality and token-based costs are preliminary; actual billed cost and agreed rollout thresholds are unavailable. Luna and Kimi could not be measured through the current Gateway setup. |
| Source verification | Keep the current Llama judge.                                                                  | The 30-claim holdout is small, includes one post-run adjudication, and has an unresolved temporal-policy example. The recent D1 replay is agreement-only and is not live shadow traffic or gold-label accuracy.                      |
| Article ranking     | Defer a model decision.                                                                        | Only one 99-candidate snapshot has been run and none of its candidates have human relevance/topic labels. Haiku 5.5 hit its output cap and used the existing fallback.                                                               |
| Billing comparison  | Defer cost-based selection.                                                                    | The runner has token-based estimates, not invoice data. The current Wrangler OAuth session cannot read AI Gateway billing metadata.                                                                                                  |

No replacement has been accepted, so no staged rollout or rollback was executed. Production
configuration remains unchanged. The current `SUMMARY_MODEL` in `wrangler.toml` is still the legacy
Haiku 4.5 route; Haiku 4.5 is excluded from all new evaluations. Do not roll a candidate out until
the quality, actual-cost, and limited-share shadow criteria are agreed and met.

The summary-generation table below records the initial pilot, which used Haiku 4.5 as the
then-current production baseline. It is historical evidence only. New evaluation runs use Haiku 5.5
as the Haiku reference and no longer include Haiku 4.5.

## Summary generation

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

## Article ranker pilot

One private fresh-source snapshot (99 candidates, 15 target picks) was run on December 11, 2026.
Haiku 5.5 used the production ranking prompt and fallback path. Clef decisions used the same
downstream source/topic/diversity selection rules. This snapshot does not include the production D1,
blocklist, robots, title/Jaccard, or semantic-dedup filters.

| Ranker              | Selected | Attempts | Latency | Input tokens | Estimated cost |
| ------------------- | -------: | -------: | ------: | -----------: | -------------: |
| Haiku 5.5 reference |       15 |        2 |  6.17 s |       23,890 |       $0.00279 |
| Clef 2              |       14 |        1 |  3.62 s |       38,206 |       $0.00917 |
| Clef                |       15 |        1 |  6.59 s |       38,206 |       $0.00917 |
| Clef Flash          |       14 |        1 |  3.46 s |       38,206 |       $0.00145 |

Haiku 5.5 hit the production 400-token output limit on both attempts, so the existing fallback
selected 15 candidates. Clef 2 and Clef Flash returned 14 picks; Clef returned 15. Clef cost uses
the catalog input-token price and excludes output pricing; Haiku cost is estimated from reported
usage. These estimates are not invoices. No relevance/topic labels have been reviewed, so this run
does not measure precision, recall, or topic agreement. It is one snapshot, not enough for a model
decision; collect at least two more snapshots and label this one in the HTML report first.

The private snapshot and outputs are ignored by Git. Rebuild the standalone HTML with:

```sh
deno task eval:models ranker-report --input .clipfeed-eval/ranker-haiku-5.5/report.json --out .clipfeed-eval/ranker-haiku-5.5/report.html
```

## Next steps

1. Check AI Gateway credits and OpenAI/Moonshot provider access, then rerun GPT-6 Luna and Kimi K3.1
   Pro on the same pilot snapshot.
2. Adjudicate the two highlighted holdout items and collect another independently labeled holdout
   sample before making a model-selection decision. Do not use holdout examples to tune prompts or
   thresholds.
3. Capture actual provider or Cloudflare billing for each route and compare it with the runner's
   token-based estimates.
4. Revisit fallback and rollback only after a candidate clears the agreed quality and cost criteria.
