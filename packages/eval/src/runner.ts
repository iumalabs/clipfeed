import {
  type AttemptRecord,
  type CaseStatus,
  type CostRecord,
  type DatasetSnapshot,
  type EvalCase,
  type EvalDataset,
  type MetricDefinition,
  type Metrics,
  type ModelInvoker,
  type ModelInvokeRequest,
  type ModelReply,
  type SuiteAdapter,
  type SuiteCaseResult,
  type SuiteRun,
  type TokenUsage,
  type VariantSpec,
} from "./types.ts";
import { canonicalJson, sha256 } from "./util.ts";

function datasetCase<TInput, TReference, TCriteria>(
  entry: EvalCase<TInput, TReference, TCriteria>,
): EvalCase<TInput, TReference, TCriteria> {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    throw new Error("Dataset cases must be objects.");
  }
  const record = entry as unknown as Record<string, unknown>;
  if (typeof record.id !== "string" || record.id.trim() === "") {
    throw new Error("Every dataset case needs a non-empty id.");
  }
  if (!("input" in record) || !("reference" in record) || !("criteria" in record)) {
    throw new Error(`Dataset case ${record.id} must define input, reference and criteria.`);
  }
  return entry;
}

export function validateDatasetShape<
  TInput,
  TReference,
  TCriteria,
>(
  raw: unknown,
): EvalDataset<TInput, TReference, TCriteria> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Dataset must be an object.");
  }
  const dataset = raw as Record<string, unknown>;
  if (typeof dataset.version !== "string" || dataset.version.trim() === "") {
    throw new Error("Dataset must have a version.");
  }
  if (!Array.isArray(dataset.cases) || dataset.cases.length === 0) {
    throw new Error("Dataset must contain at least one case.");
  }
  if (
    dataset.metadata !== undefined &&
    (typeof dataset.metadata !== "object" || dataset.metadata === null ||
      Array.isArray(dataset.metadata))
  ) {
    throw new Error("Dataset metadata must be an object.");
  }
  const ids = new Set<string>();
  const cases = dataset.cases.map((entry) => {
    const checked = datasetCase(entry as EvalCase<TInput, TReference, TCriteria>);
    if (ids.has(checked.id)) throw new Error(`Duplicate dataset case id: ${checked.id}.`);
    ids.add(checked.id);
    return checked;
  });
  return {
    version: dataset.version,
    cases,
    ...(dataset.metadata ? { metadata: dataset.metadata as Record<string, unknown> } : {}),
  };
}

export async function snapshotDataset<
  TInput,
  TReference,
  TCriteria,
>(
  dataset: EvalDataset<TInput, TReference, TCriteria>,
): Promise<DatasetSnapshot<TInput, TReference, TCriteria>> {
  const validated = validateDatasetShape<TInput, TReference, TCriteria>(dataset);
  const digest = await sha256(canonicalJson({
    version: validated.version,
    cases: validated.cases,
    metadata: validated.metadata,
  }));
  return { ...validated, sha256: digest };
}

export function isDatasetSnapshot<
  TInput,
  TReference,
  TCriteria,
>(
  value:
    | EvalDataset<TInput, TReference, TCriteria>
    | DatasetSnapshot<TInput, TReference, TCriteria>,
): value is DatasetSnapshot<TInput, TReference, TCriteria> {
  return typeof (value as DatasetSnapshot<TInput, TReference, TCriteria>).sha256 === "string";
}

export async function verifySnapshot<TCase extends EvalCase>(
  snapshot: DatasetSnapshot<TCase["input"], TCase["reference"], TCase["criteria"]>,
): Promise<DatasetSnapshot<TCase["input"], TCase["reference"], TCase["criteria"]>> {
  const validated = validateDatasetShape<TCase["input"], TCase["reference"], TCase["criteria"]>(
    snapshot,
  );
  const digest = await sha256(canonicalJson({
    version: validated.version,
    cases: validated.cases,
    metadata: validated.metadata,
  }));
  if (digest !== snapshot.sha256) {
    throw new Error("Dataset snapshot hash does not match its contents.");
  }
  return { ...validated, sha256: snapshot.sha256 };
}

function finiteCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

export function estimateCost(
  model: VariantSpec["model"],
  usage: TokenUsage,
): { estimatedUsd: number | null; method: string | null } {
  const inputPrice = model.inputPricePerMillion;
  const outputPrice = model.outputPricePerMillion;
  if (
    usage.inputTokens === null || usage.outputTokens === null ||
    typeof inputPrice !== "number" || !Number.isFinite(inputPrice) || inputPrice < 0 ||
    typeof outputPrice !== "number" || !Number.isFinite(outputPrice) || outputPrice < 0
  ) {
    return { estimatedUsd: null, method: null };
  }
  return {
    estimatedUsd: (usage.inputTokens * inputPrice + usage.outputTokens * outputPrice) / 1_000_000,
    method: "Estimated from reported tokens and configured catalog prices.",
  };
}

function replyRecord(reply: ModelReply): {
  text: string;
  returnedModel: string | null;
  provider: string | null;
  httpStatus: number | null;
  usage: TokenUsage;
  estimatedUsd: number | null;
  measuredUsd: number | null;
} {
  return {
    text: typeof reply?.text === "string" ? reply.text : "",
    returnedModel: typeof reply?.returnedModel === "string" ? reply.returnedModel : null,
    provider: typeof reply?.provider === "string" ? reply.provider : null,
    httpStatus: typeof reply?.httpStatus === "number" && Number.isFinite(reply.httpStatus)
      ? reply.httpStatus
      : null,
    usage: {
      inputTokens: finiteCount(reply?.inputTokens),
      outputTokens: finiteCount(reply?.outputTokens),
    },
    estimatedUsd: finiteCount(reply?.estimatedUsd),
    measuredUsd: finiteCount(reply?.measuredUsd),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function caseStatus(output: unknown, error: string | null): CaseStatus {
  if (output !== null && output !== undefined) return "valid";
  if (error !== null) return "error";
  return "invalid";
}

export interface RunSuiteOptions<
  TCase extends EvalCase,
  TOutput,
  TMetrics extends Metrics,
> {
  suite: SuiteAdapter<TCase, TOutput, TMetrics>;
  dataset:
    | EvalDataset<TCase["input"], TCase["reference"], TCase["criteria"]>
    | DatasetSnapshot<TCase["input"], TCase["reference"], TCase["criteria"]>;
  variants: VariantSpec[];
  invoke: ModelInvoker;
  baselineVariantId?: string | null;
  reviews?: ReadonlyArray<unknown>;
  now?: Date;
  runId?: string;
  metadata?: Record<string, unknown>;
  onCase?: (result: SuiteCaseResult<TCase, TOutput, TMetrics>) => void;
}

function metricDefinitions<
  TCase extends EvalCase,
  TOutput,
  TMetrics extends Metrics,
>(
  suite: SuiteAdapter<TCase, TOutput, TMetrics>,
  results: Array<SuiteCaseResult<TCase, TOutput, TMetrics>>,
): MetricDefinition[] {
  const provided = suite.metrics ?? [];
  const known = new Set(provided.map((definition) => definition.key));
  const auto: MetricDefinition[] = [];
  for (const result of results) {
    if (!result.metrics) continue;
    for (const key of Object.keys(result.metrics)) {
      if (!known.has(key)) {
        known.add(key);
        auto.push({ key, label: key, aggregation: "mean" });
      }
    }
  }
  return [...provided, ...auto];
}

export async function runSuite<
  TCase extends EvalCase,
  TOutput,
  TMetrics extends Metrics,
>(
  options: RunSuiteOptions<TCase, TOutput, TMetrics>,
): Promise<SuiteRun<TCase, TOutput, TMetrics>> {
  const { suite, variants, invoke } = options;
  if (!variants.length) throw new Error("Select at least one variant.");
  const variantIds = new Set<string>();
  for (const variant of variants) {
    if (variantIds.has(variant.id)) throw new Error(`Duplicate variant id: ${variant.id}.`);
    variantIds.add(variant.id);
    if (variant.maxAttempts !== undefined) {
      if (!Number.isInteger(variant.maxAttempts) || variant.maxAttempts < 1) {
        throw new Error(`Variant ${variant.id} has an invalid maxAttempts.`);
      }
    }
  }
  const baselineVariantId = options.baselineVariantId === undefined
    ? variants[0].id
    : options.baselineVariantId;
  if (baselineVariantId !== null && !variantIds.has(baselineVariantId)) {
    throw new Error("Baseline variant is not part of this run.");
  }

  const dataset = isDatasetSnapshot(options.dataset)
    ? await verifySnapshot<TCase>(options.dataset)
    : await snapshotDataset(options.dataset);

  const results: Array<SuiteCaseResult<TCase, TOutput, TMetrics>> = [];
  for (const rawCase of dataset.cases) {
    const currentCase = rawCase as TCase;
    for (const variant of variants) {
      const maxAttempts = variant.maxAttempts ?? 1;
      const attempts: Array<AttemptRecord<TOutput>> = [];
      for (let number = 1; number <= maxAttempts; number++) {
        const previousAttempt = attempts.at(-1) ?? null;
        const request = suite.buildRequest({
          case: currentCase,
          variant,
          attempt: number,
          previousAttempt,
        });
        const invokeRequest: ModelInvokeRequest = {
          model: variant.model,
          system: request.system,
          user: request.user,
          maxTokens: request.maxTokens,
          ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
          ...(request.metadata !== undefined ? { metadata: request.metadata } : {}),
        };
        const started = performance.now();
        let attempt: AttemptRecord<TOutput>;
        try {
          const reply = await invoke(invokeRequest);
          const normalized = replyRecord(reply);
          let outcome: { output: TOutput | null; violations?: string[] };
          let evaluateError: string | null = null;
          try {
            outcome = suite.evaluateReply({
              case: currentCase,
              variant,
              attempt: number,
              reply,
            });
          } catch (error) {
            outcome = { output: null, violations: [] };
            evaluateError = errorMessage(error);
          }
          const costEstimate = estimateCost(variant.model, normalized.usage);
          const cost: CostRecord = {
            estimatedUsd: normalized.estimatedUsd ?? costEstimate.estimatedUsd,
            measuredUsd: normalized.measuredUsd,
            estimationMethod: normalized.estimatedUsd !== null
              ? "Provider adapter reported cost estimate."
              : costEstimate.method,
          };
          attempt = {
            number,
            latencyMs: Math.round(performance.now() - started),
            returnedModel: normalized.returnedModel,
            provider: normalized.provider ?? variant.model.provider,
            httpStatus: normalized.httpStatus,
            rawOutput: normalized.text,
            output: outcome.output,
            violations: outcome.violations ?? [],
            error: evaluateError,
            usage: normalized.usage,
            cost,
          };
        } catch (error) {
          attempt = {
            number,
            latencyMs: Math.round(performance.now() - started),
            returnedModel: null,
            provider: variant.model.provider,
            httpStatus: null,
            rawOutput: null,
            output: null,
            violations: [],
            error: errorMessage(error),
            usage: { inputTokens: null, outputTokens: null },
            cost: { estimatedUsd: null, measuredUsd: null, estimationMethod: null },
          };
        }
        attempts.push(attempt);
        if (number >= maxAttempts) break;
        if (!suite.shouldRetry({ case: currentCase, variant, attempt, maxAttempts })) break;
      }
      const last = attempts[attempts.length - 1];
      const output = last?.output ?? null;
      const status = caseStatus(output, last?.error ?? null);
      const metrics = output !== null
        ? suite.grade({
          case: currentCase,
          variant,
          attempts,
          output,
          ...(options.reviews ? { reviews: options.reviews } : {}),
        })
        : null;
      const result: SuiteCaseResult<TCase, TOutput, TMetrics> = {
        caseId: currentCase.id,
        variantId: variant.id,
        status,
        attempts,
        output,
        metrics,
        error: status === "error" && last ? last.error : null,
      };
      results.push(result);
      options.onCase?.(result);
    }
  }

  return {
    format: "iuma-eval-run/1",
    suite: { id: suite.id, version: suite.version },
    runId: options.runId ?? crypto.randomUUID(),
    createdAt: (options.now ?? new Date()).toISOString(),
    dataset,
    variants,
    metrics: metricDefinitions(suite, results),
    baselineVariantId,
    cases: results,
    ...(options.metadata ? { metadata: options.metadata } : {}),
  };
}

export interface ScoreRunOptions {
  reviews?: ReadonlyArray<unknown>;
  reparse?: boolean;
  scoredAt?: Date;
}

// Re-grades a saved run from its captured raw outputs without calling any
// model provider. Existing usage/latency/cost metadata is preserved; the
// suite's parser and grading criteria are reapplied.
export function scoreRun<
  TCase extends EvalCase,
  TOutput,
  TMetrics extends Metrics,
>(
  run: SuiteRun<TCase, TOutput, TMetrics>,
  suite: SuiteAdapter<TCase, TOutput, TMetrics>,
  options: ScoreRunOptions = {},
): SuiteRun<TCase, TOutput, TMetrics> {
  if (run.format !== "iuma-eval-run/1") throw new Error("Unsupported evaluation run format.");
  if (run.suite.id !== suite.id) {
    throw new Error(`Run suite ${run.suite.id} does not match ${suite.id}.`);
  }
  const caseById = new Map(run.dataset.cases.map((entry) => [entry.id, entry as TCase]));
  const reparse = options.reparse !== false;
  const cases = run.cases.map((result) => {
    const currentCase = caseById.get(result.caseId);
    if (!currentCase) throw new Error(`Run case ${result.caseId} is missing from its dataset.`);
    const variant = run.variants.find((entry) => entry.id === result.variantId);
    if (!variant) throw new Error(`Run variant ${result.variantId} is missing from its variants.`);
    const attempts = result.attempts.map((attempt) => {
      if (!reparse || attempt.rawOutput === null) return attempt;
      try {
        const outcome = suite.evaluateReply({
          case: currentCase,
          variant,
          attempt: attempt.number,
          reply: {
            text: attempt.rawOutput,
            returnedModel: attempt.returnedModel,
            provider: attempt.provider,
            httpStatus: attempt.httpStatus,
            inputTokens: attempt.usage.inputTokens,
            outputTokens: attempt.usage.outputTokens,
            measuredUsd: attempt.cost.measuredUsd,
          },
        });
        return {
          ...attempt,
          output: outcome.output,
          violations: outcome.violations ?? [],
          error: attempt.error === null ? null : attempt.error,
        };
      } catch (error) {
        return {
          ...attempt,
          output: null,
          violations: [],
          error: errorMessage(error),
        };
      }
    });
    const last = attempts[attempts.length - 1];
    const output = last?.output ?? null;
    const status = caseStatus(output, last?.error ?? null);
    const metrics = output !== null
      ? suite.grade({
        case: currentCase,
        variant,
        attempts,
        output,
        ...(options.reviews ? { reviews: options.reviews } : {}),
      })
      : null;
    return {
      ...result,
      status,
      attempts,
      output,
      metrics,
      error: status === "error" && last ? last.error : null,
    };
  });
  const scoredRun: SuiteRun<TCase, TOutput, TMetrics> = {
    ...run,
    metrics: metricDefinitions(suite, cases),
    cases,
  };
  if (options.scoredAt) {
    scoredRun.metadata = { ...(run.metadata ?? {}), scoredAt: options.scoredAt.toISOString() };
  }
  return scoredRun;
}

// Reruns the selected variants over the exact immutable snapshot captured
// by a previous run (same dataset version/hash), without touching any
// production state.
export async function rerunSuite<
  TCase extends EvalCase,
  TOutput,
  TMetrics extends Metrics,
>(
  previousRun: SuiteRun<TCase, TOutput, TMetrics>,
  options: Omit<RunSuiteOptions<TCase, TOutput, TMetrics>, "dataset">,
): Promise<SuiteRun<TCase, TOutput, TMetrics>> {
  if (previousRun.format !== "iuma-eval-run/1") {
    throw new Error("Unsupported evaluation run format.");
  }
  if (previousRun.suite.id !== options.suite.id) {
    throw new Error(
      `Run suite ${previousRun.suite.id} does not match ${options.suite.id}.`,
    );
  }
  const baselineVariantId = options.baselineVariantId === undefined
    ? (previousRun.baselineVariantId &&
        options.variants.some((variant) => variant.id === previousRun.baselineVariantId)
      ? previousRun.baselineVariantId
      : options.variants[0]?.id)
    : options.baselineVariantId;
  return await runSuite({
    ...options,
    dataset: previousRun.dataset,
    ...(baselineVariantId !== undefined ? { baselineVariantId } : {}),
  });
}

export function validateSuiteRun<TCase extends EvalCase = EvalCase>(
  raw: unknown,
): SuiteRun<TCase> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Evaluation run must be an object.");
  }
  const run = raw as Record<string, unknown>;
  if (run.format !== "iuma-eval-run/1") throw new Error("Expected an iuma-eval-run/1 report.");
  const suite = run.suite as Record<string, unknown> | undefined;
  const dataset = run.dataset as Record<string, unknown> | undefined;
  if (
    !suite || typeof suite.id !== "string" || typeof suite.version !== "string" ||
    !dataset || typeof dataset.version !== "string" || typeof dataset.sha256 !== "string" ||
    !Array.isArray(dataset.cases) || !Array.isArray(run.variants) ||
    !Array.isArray(run.cases) || !Array.isArray(run.metrics)
  ) {
    throw new Error("Evaluation run is missing required fields.");
  }
  return raw as SuiteRun<TCase>;
}
