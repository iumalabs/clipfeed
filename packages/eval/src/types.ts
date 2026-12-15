// Shared, product-agnostic evaluation run format and adapter contracts.
//
// Product-specific prompts, parsers and grading criteria stay in the
// product's own suite adapter; this package only defines the common
// snapshot/run shape, execution contract and reporting metadata.

export interface EvalCase<TInput = unknown, TReference = unknown, TCriteria = unknown> {
  id: string;
  input: TInput;
  reference: TReference;
  criteria: TCriteria;
}

export interface EvalDataset<TInput = unknown, TReference = unknown, TCriteria = unknown> {
  version: string;
  cases: Array<EvalCase<TInput, TReference, TCriteria>>;
  metadata?: Record<string, unknown>;
}

export interface DatasetSnapshot<TInput = unknown, TReference = unknown, TCriteria = unknown>
  extends EvalDataset<TInput, TReference, TCriteria> {
  sha256: string;
}

export interface PromptSpec {
  id: string;
  version: string;
  sha256: string;
}

export interface ModelSpec {
  id: string;
  name?: string;
  provider: string;
  protocol?: string;
  inputPricePerMillion?: number | null;
  outputPricePerMillion?: number | null;
  options?: Record<string, unknown>;
}

export interface VariantSpec {
  id: string;
  name: string;
  model: ModelSpec;
  prompt: PromptSpec;
  parameters: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  // Suite-defined retry ceiling (default 1, no retry). Retry semantics
  // stay with the suite via shouldRetry below.
  maxAttempts?: number;
}

export interface ModelInvokeRequest {
  model: ModelSpec;
  system: string;
  user: string;
  maxTokens: number;
  timeoutMs?: number;
  metadata?: Record<string, unknown>;
}

export interface ModelReply {
  text: string;
  returnedModel?: string | null;
  provider?: string | null;
  httpStatus?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  // Provider adapter-supplied cost estimate; when absent the runner
  // computes one from token usage and model catalog prices.
  estimatedUsd?: number | null;
  measuredUsd?: number | null;
}

export type ModelInvoker = (request: ModelInvokeRequest) => Promise<ModelReply>;

export interface SuiteRequest {
  system: string;
  user: string;
  maxTokens: number;
  timeoutMs?: number;
  metadata?: Record<string, unknown>;
}

export interface AttemptOutcome<TOutput> {
  output: TOutput | null;
  violations?: string[];
}

export interface TokenUsage {
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface CostRecord {
  // Estimated from reported usage and configured prices, or null when
  // usage/pricing is unavailable. Never coerced to 0 for missing data.
  estimatedUsd: number | null;
  // Provider-reported billed amount when available; null otherwise.
  measuredUsd: number | null;
  estimationMethod: string | null;
}

export interface AttemptRecord<TOutput = unknown> {
  number: number;
  latencyMs: number;
  returnedModel: string | null;
  provider: string | null;
  httpStatus: number | null;
  rawOutput: string | null;
  output: TOutput | null;
  violations: string[];
  error: string | null;
  usage: TokenUsage;
  cost: CostRecord;
}

export type CaseStatus = "valid" | "invalid" | "error";

export type Metrics = Record<string, number | null>;

export interface SuiteCaseResult<
  TCase extends EvalCase = EvalCase,
  TOutput = unknown,
  TMetrics extends Metrics = Metrics,
> {
  caseId: string;
  variantId: string;
  status: CaseStatus;
  attempts: Array<AttemptRecord<TOutput>>;
  output: TOutput | null;
  metrics: TMetrics | null;
  error: string | null;
}

export interface MetricDefinition {
  key: string;
  label: string;
  aggregation: "sum" | "mean";
  format?: "number" | "percent" | "usd";
}

export interface SuiteRun<
  TCase extends EvalCase = EvalCase,
  TOutput = unknown,
  TMetrics extends Metrics = Metrics,
> {
  format: "iuma-eval-run/1";
  suite: { id: string; version: string };
  runId: string;
  createdAt: string;
  dataset: DatasetSnapshot<TCase["input"], TCase["reference"], TCase["criteria"]>;
  variants: VariantSpec[];
  metrics: MetricDefinition[];
  baselineVariantId: string | null;
  cases: Array<SuiteCaseResult<TCase, TOutput, TMetrics>>;
  metadata?: Record<string, unknown>;
}

export interface BuildRequestContext<
  TCase extends EvalCase = EvalCase,
  TOutput = unknown,
> {
  case: TCase;
  variant: VariantSpec;
  attempt: number;
  previousAttempt: AttemptRecord<TOutput> | null;
}

export interface EvaluateReplyContext<
  TCase extends EvalCase = EvalCase,
  TOutput = unknown,
> {
  case: TCase;
  variant: VariantSpec;
  attempt: number;
  reply: ModelReply;
}

export interface ShouldRetryContext<
  TCase extends EvalCase = EvalCase,
  TOutput = unknown,
> {
  case: TCase;
  variant: VariantSpec;
  attempt: AttemptRecord<TOutput>;
  maxAttempts: number;
}

export interface GradeContext<
  TCase extends EvalCase = EvalCase,
  TOutput = unknown,
> {
  case: TCase;
  variant: VariantSpec;
  attempts: Array<AttemptRecord<TOutput>>;
  output: TOutput | null;
  reviews?: ReadonlyArray<unknown>;
}

export interface SuiteAdapter<
  TCase extends EvalCase = EvalCase,
  TOutput = unknown,
  TMetrics extends Metrics = Metrics,
> {
  id: string;
  version: string;
  validateDataset(
    raw: unknown,
  ):
    | EvalDataset<TCase["input"], TCase["reference"], TCase["criteria"]>
    | Promise<EvalDataset<TCase["input"], TCase["reference"], TCase["criteria"]>>;
  buildRequest(ctx: BuildRequestContext<TCase, TOutput>): SuiteRequest;
  evaluateReply(ctx: EvaluateReplyContext<TCase, TOutput>): AttemptOutcome<TOutput>;
  shouldRetry(ctx: ShouldRetryContext<TCase, TOutput>): boolean;
  grade(ctx: GradeContext<TCase, TOutput>): TMetrics | null;
  metrics?: MetricDefinition[];
}
