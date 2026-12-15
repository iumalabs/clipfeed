# Reusable evaluation runner

ClipFeed and sibling Iuma services share the generic evaluation engine in
[`packages/eval/src/`](../packages/eval/src/). Product-specific production prompts, parsers and
grading criteria stay in each product's own suite adapter:

- **ClipFeed summary** —
  [`scripts/model-eval/summary-suite.ts`](../scripts/model-eval/summary-suite.ts) reuses the
  production `summarize.ts` prompts, JSON parsing, validation/correction retry and manual fact
  review semantics. Existing `deno task eval:models` commands and version 1 report files keep
  working.
- **SlangBot entry** —
  [`scripts/model-eval/slangbot-suite.ts`](../scripts/model-eval/slangbot-suite.ts) is a
  self-contained sibling-service example (synthetic fixture included). It imports only
  `packages/eval` and never ClipFeed code; the ClipFeed suite likewise never imports SlangBot code.

The generic package has no product imports. It is usable locally or from CI before any hosted runner
is needed; a scheduled internal Worker can reuse the same run format later if multiple services need
shared history or central review.

## Run format (`iuma-eval-run/1`)

Every run stores:

- `suite` (`id`, `version`), `runId`, `createdAt`, and `baselineVariantId`.
- `dataset`: an immutable snapshot with the dataset `version`, content `sha256`, and typed `cases`
  (`id`, `input`, `reference`, `criteria`). Reruns verify the hash and reuse the exact snapshot.
- `variants`: each variant names its exact `model` (ID, provider, protocol, catalog prices and
  options), `prompt` (`id`, `version`, `sha256`), `parameters` and optional `maxAttempts`.
- `metrics`: suite-owned metric definitions (label, aggregation, display format).
- `cases`: one result per case and variant with typed `output`, suite-specific `metrics`, status
  (`valid` / `invalid` / `error`), and every `attempt` (`latencyMs`, returned model/provider, raw
  output, violations, error, token usage, cost).

Token usage is nullable at the field level: `null` means the provider did not report usage and is
always distinct from a reported `0`. Cost records estimated USD (reported tokens × configured
catalog prices) separately from measured USD (provider-reported billing); either can be `null`
independently. Suite graders receive optional review records keyed per case/variant, so ClipFeed's
manual fact-coverage and material-error review flow applies to both fresh runs and rescoring.

## Commands

All run artifacts belong in the Git-ignored `.clipfeed-eval/` directory (written with private
permissions). Replays only call inference and write evaluation artifacts — they never update
production articles, queues or Telegram.

```sh
# Run a suite (ClipFeed summary, or the SlangBot entry example/fixture).
deno task eval:suite run --suite clipfeed-summary \
  --dataset .clipfeed-eval/dataset.json --models anthropic/claude-haiku-5.5,openai/gpt-6-luna \
  --languages ru,en --out-dir .clipfeed-eval/summary-suite-run
deno task eval:suite run --suite slangbot-entry \
  --models anthropic/claude-haiku-5.5 --out-dir .clipfeed-eval/slangbot-suite-run

# Rerun selected variants against the previous run's fixed snapshot.
deno task eval:suite rerun --input .clipfeed-eval/summary-suite-run/run.json \
  --models openai/gpt-6-luna --languages ru --out-dir .clipfeed-eval/summary-suite-rerun

# Re-score saved raw outputs (optionally with manual ClipFeed reviews) without model calls.
deno task eval:suite score --input .clipfeed-eval/summary-suite-run/run.json \
  --reviews .clipfeed-eval/summary-suite-run/reviews.json

# Rebuild a standalone HTML report from saved JSON.
deno task eval:suite report --input .clipfeed-eval/summary-suite-run/run.json \
  --baseline "anthropic/claude-haiku-5.5:ru"

# Compare a baseline and a candidate over identical dataset snapshots.
deno task eval:suite compare \
  --baseline .clipfeed-eval/summary-suite-run/run.json \
  --candidate .clipfeed-eval/summary-suite-rerun/run.json
```

`compare` verifies that both runs have the same suite, dataset version and snapshot hash and covers
the same cases. The HTML comparison lists attempts, latency, token usage, estimated and measured
cost, cost per valid output, and every suite-specific metric with candidate-minus-baseline deltas.
As with the legacy evaluator, live inference requires an authenticated Unified Billing AI Gateway
without BYOK (`CF_AI_GATEWAY_ID`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`). Provider/model
selection is configured per variant; the shared Cloudflare Gateway invoker supports Messages,
Responses, Chat Completions and Workers AI protocols and keeps payload logging disabled.

## Promptfoo assessment

Promptfoo can invoke the same providers and prompts and offers its own assertions, but mapping the
existing ClipFeed result/review semantics onto it would require custom assertions/providers for:
per-attempt validation retries and late output capture, review records keyed by
`articleId + model + language`, batch replacement reruns over an identical snapshot, decision-model
confidence extraction, and offline re-scoring of stored raw outputs without new calls. Its native
result shape would then need a conversion layer back into `iuma-eval-run/1` for comparison with
sibling suites. We evaluated the adapter path and keep the native runner for this slice; revisit
Promptfoo only if its native assertion/review features become a hard requirement.
