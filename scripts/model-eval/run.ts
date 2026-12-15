import { MAX_TEXT_CHARS } from "../../packages/api/src/pipeline/extract.ts";
import {
  buildEnglishSystemPrompt,
  buildEnglishUserMessage,
  buildSystemPrompt,
  buildUserMessage,
  correctiveValidationMessage,
  DEFAULT_STRICT_SPEC,
  SUMMARIZE_CALL_TIMEOUT_MS,
} from "../../packages/api/src/pipeline/summarize.ts";
import {
  type EvalDataset as GenericEvalDataset,
  type Metrics,
  runSuite,
  type SuiteCaseResult as SuiteCaseResultShape,
  type SuiteRun,
} from "../../packages/eval/src/mod.ts";
import { type EvalDataset, sha256 } from "./dataset.ts";
import { type ModelReply as LegacyModelReply, models } from "./providers.ts";
import {
  createSummaryVariants,
  type SummaryCase,
  type SummaryOutput,
  summarySuite,
  toSummaryDataset,
} from "./summary-suite.ts";

export type Language = "ru" | "en";
type Model = typeof models[number];
type Infer = (
  model: Model,
  system: string,
  user: string,
  budget: number,
) => Promise<LegacyModelReply>;
type Summary = SummaryOutput;

export interface Attempt {
  elapsedMs: number;
  reply?: LegacyModelReply;
  violations?: string[];
  error?: string;
  summary?: Summary;
}

export interface EvalCase {
  articleId: string;
  modelId: string;
  language: Language;
  attempts: Attempt[];
}

export interface EvalRun {
  version: 1;
  createdAt: string;
  dataset: EvalDataset;
  promptSha256: string;
  tokenBudget: number;
  maxInputChars: number;
  inputCapAppliedTo: number;
  models: Model[];
  cases: EvalCase[];
  modelRunDates?: Record<string, string>;
  mode?: "recent-summary-replay";
  requestTimeoutMs?: number;
}

export const summaryReplayModelIds = ["anthropic/claude-haiku-5.5", "openai/gpt-6-luna"] as const;
export const summaryReplayRequestTimeoutMs = SUMMARIZE_CALL_TIMEOUT_MS;
export const summaryReplayMaxArticles = 10;

const systems = {
  ru: buildSystemPrompt(DEFAULT_STRICT_SPEC),
  en: buildEnglishSystemPrompt(DEFAULT_STRICT_SPEC),
};

function toLegacyAttempt(
  attempt: SuiteCaseResultShape<SummaryCase, SummaryOutput, Metrics>["attempts"][number],
): Attempt {
  const legacy: Attempt = { elapsedMs: attempt.latencyMs };
  if (attempt.rawOutput !== null) {
    legacy.reply = {
      text: attempt.rawOutput,
      returnedModel: attempt.returnedModel,
      inputTokens: attempt.usage.inputTokens,
      outputTokens: attempt.usage.outputTokens,
      estimatedUsd: attempt.cost.estimatedUsd,
    };
  }
  if (attempt.violations.length) legacy.violations = attempt.violations;
  if (attempt.error !== null) legacy.error = attempt.error;
  if (attempt.output !== null) legacy.summary = attempt.output;
  return legacy;
}

function toLegacyRun(
  suiteRun: SuiteRun<SummaryCase, SummaryOutput, Metrics>,
  sourceDataset: EvalDataset,
  selectedModels: Model[],
  options: {
    tokenBudget: number;
    maxInputChars: number;
    recentReplay?: boolean;
    promptSha256: string;
  },
): EvalRun {
  const cases: EvalCase[] = suiteRun.cases.map((result) => {
    const variant = suiteRun.variants.find((entry) => entry.id === result.variantId)!;
    const language = variant.parameters.language as Language;
    return {
      articleId: result.caseId,
      modelId: variant.model.id,
      language,
      attempts: result.attempts.map(toLegacyAttempt),
    };
  });
  const run: EvalRun = {
    version: 1,
    createdAt: suiteRun.createdAt,
    dataset: sourceDataset,
    promptSha256: options.promptSha256,
    tokenBudget: options.tokenBudget,
    maxInputChars: options.maxInputChars,
    inputCapAppliedTo:
      sourceDataset.articles.filter((article) => article.text.length > options.maxInputChars)
        .length,
    models: selectedModels,
    cases,
    ...(options.recentReplay
      ? { mode: "recent-summary-replay" as const, requestTimeoutMs: summaryReplayRequestTimeoutMs }
      : {}),
  };
  return run;
}

export async function runEval(
  dataset: EvalDataset,
  modelIds: string[],
  languages: Language[],
  infer: Infer,
  options: { recentReplay?: boolean; onCase?: (result: EvalCase) => void } = {},
): Promise<EvalRun> {
  const selected = models.filter((model) => modelIds.includes(model.id));
  if (selected.length !== modelIds.length || !selected.length) {
    throw new Error("Unknown or duplicate model ID.");
  }
  if (
    options.recentReplay && (
      languages.length !== 1 || languages[0] !== "ru" || !dataset.articles.length ||
      dataset.articles.length > summaryReplayMaxArticles ||
      selected.length !== summaryReplayModelIds.length ||
      !selected.every((model) => summaryReplayModelIds.some((id) => id === model.id))
    )
  ) {
    throw new Error("Recent summary replay requires 1–10 articles, RU, Haiku 5.5, and Luna.");
  }
  const tokenBudget = options.recentReplay ? DEFAULT_STRICT_SPEC.maxTokens : 4096;
  const maxInputChars = options.recentReplay ? MAX_TEXT_CHARS : 24_000;
  const promptSha256 = await sha256(
    JSON.stringify({
      systems,
      user: buildUserMessage.toString(),
      englishUser: buildEnglishUserMessage.toString(),
      retry: correctiveValidationMessage.toString(),
      spec: DEFAULT_STRICT_SPEC,
      tokenBudget,
      maxInputChars,
    }),
  );
  const variants = await createSummaryVariants(modelIds, languages, {
    recentReplay: options.recentReplay,
  });
  const genericDataset: GenericEvalDataset<
    SummaryCase["input"],
    SummaryCase["reference"],
    SummaryCase["criteria"]
  > = toSummaryDataset(dataset);
  const selectedById = new Map(selected.map((model) => [model.id, model]));
  const onCase = options.onCase
    ? (result: SuiteCaseResultShape<SummaryCase, SummaryOutput, Metrics>) => {
      const variant = variants.find((entry) => entry.id === result.variantId)!;
      options.onCase!({
        articleId: result.caseId,
        modelId: variant.model.id,
        language: variant.parameters.language as Language,
        attempts: result.attempts.map(toLegacyAttempt),
      });
    }
    : undefined;
  const suiteRun = await runSuite({
    suite: summarySuite,
    dataset: genericDataset,
    variants,
    baselineVariantId: variants[0].id,
    invoke: async (request) => {
      const model = selectedById.get(request.model.id);
      if (!model) throw new Error(`Unknown model ${request.model.id}.`);
      const reply = await infer(model, request.system, request.user, request.maxTokens);
      return {
        text: reply.text,
        returnedModel: reply.returnedModel,
        provider: model.provider,
        httpStatus: 200,
        inputTokens: reply.inputTokens,
        outputTokens: reply.outputTokens,
        estimatedUsd: reply.estimatedUsd,
      };
    },
    ...(onCase ? { onCase } : {}),
  });
  return toLegacyRun(suiteRun, dataset, selected, {
    tokenBudget,
    maxInputChars,
    ...(options.recentReplay ? { recentReplay: true } : {}),
    promptSha256,
  });
}
