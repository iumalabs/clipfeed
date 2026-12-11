# Model Evaluation Results

Status: preliminary. No production model change is recommended from these small samples.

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

Haiku 5.5 is a promising cost candidate in this pilot, but ten cases are not enough to replace the
production Haiku 4.5 route. Gemma 4 was cheaper but accepted fewer English cases. DeepSeek needed
more retries and its estimated cost advantage was not consistent across languages. Keep the
production configuration until a larger, representative run confirms quality and actual billed cost.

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

The current Llama judge, Clef Flash, and Clef were run on 15 development claims and 12 held-out
claims from private D1 snapshots.

| Model                   | Development | Holdout |
| ----------------------- | ----------: | ------: |
| Llama 3.3 70B (current) |       14/15 |   11/12 |
| Clef Flash              |       14/15 |   11/12 |
| Clef                    |       15/15 |   11/12 |

The holdout set is too small to justify a production switch. Keep Llama as the production judge and
run Clef in shadow mode while expanding the labeled set. Do not tune a confidence threshold from
these 12 claims.

All three models disagreed with one gold label about whether meeting GitHub's VIP qualification
threshold guarantees an invitation. Their answers cited the article's FAQ about the previous
eligibility criteria; the article says the new announcement does not specify whether its thresholds
guarantee an invitation. Keep the claim labeled `unsupported` for now, and adjudicate the
old-versus-new criteria distinction before using it in a later benchmark.

## Next steps

1. Check AI Gateway credits and OpenAI/Moonshot provider access, then rerun GPT-6 Luna and Kimi K3.1
   Pro on the same pilot snapshot.
2. Expand the private labeled D1 dataset before making any model-selection decision. Keep the
   holdout fixed and do not use it to tune prompts or thresholds.
3. Capture actual provider or Cloudflare billing for each route and compare it with the runner's
   token-based estimates.
4. Revisit fallback and rollback only after a candidate clears the agreed quality and cost criteria.
