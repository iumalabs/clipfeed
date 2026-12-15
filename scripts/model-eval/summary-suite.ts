import { MAX_TEXT_CHARS } from "../../packages/api/src/pipeline/extract.ts";
import {
  buildEnglishSystemPrompt,
  buildEnglishUserMessage,
  buildSystemPrompt,
  buildUserMessage,
  correctiveValidationMessage,
  DEFAULT_STRICT_SPEC,
  parseEnglishJsonWithDiagnostics,
  parseSummaryJsonWithDiagnostics,
  SUMMARIZE_CALL_TIMEOUT_MS,
  validateEnglishFields,
  validateSummary,
} from "../../packages/api/src/pipeline/summarize.ts";
import {
  type AttemptOutcome,
  type EvalCase,
  type EvalDataset,
  type MetricDefinition,
  type Metrics,
  type SuiteAdapter,
  type SuiteRequest,
  type VariantSpec,
} from "../../packages/eval/src/mod.ts";
import { sha256 } from "../../packages/eval/src/util.ts";
import type { EvalDataset as LegacyEvalDataset } from "./dataset.ts";
import { readDataset } from "./dataset.ts";
import { models } from "./providers.ts";

export type SummaryLanguage = "ru" | "en";

export interface SummaryCaseInput {
  title: string;
  text: string;
}

export interface SummaryCaseReference {
  requiredFacts: string[];
  claims: LegacyEvalDataset["articles"][number]["claims"];
}

export interface SummaryCaseCriteria {
  source: string | null;
  originalLanguage: string | null;
  split: string;
  textSha256: string;
}

export interface SummaryCase
  extends EvalCase<SummaryCaseInput, SummaryCaseReference, SummaryCaseCriteria> {}

export interface SummaryOutput {
  title: string;
  tldr: string;
  body: string[];
  bullets: string[];
}

export type SummaryMetrics = Metrics;

export interface SummaryReview {
  articleId: string;
  modelId: string;
  language: SummaryLanguage;
  coveredFactIndices: number[];
  errors: string[];
}

export const SUMMARY_PROMPT_VERSION = "strict-default-v1";

const systems = {
  ru: buildSystemPrompt(DEFAULT_STRICT_SPEC),
  en: buildEnglishSystemPrompt(DEFAULT_STRICT_SPEC),
};

export function isSummaryLanguage(value: unknown): value is SummaryLanguage {
  return value === "ru" || value === "en";
}

export function toSummaryDataset(
  dataset: LegacyEvalDataset,
): EvalDataset<SummaryCaseInput, SummaryCaseReference, SummaryCaseCriteria> {
  if (!dataset.articles.length) throw new Error("Dataset must contain at least one article.");
  return {
    version: dataset.version,
    metadata: {
      sampledAt: dataset.sampledAt,
      ...(dataset.recentSince ? { recentSince: dataset.recentSince } : {}),
    },
    cases: dataset.articles.map((article) => ({
      id: article.id,
      input: { title: article.title, text: article.text },
      reference: { requiredFacts: article.requiredFacts, claims: article.claims },
      criteria: {
        source: article.source,
        originalLanguage: article.originalLanguage,
        split: article.split,
        textSha256: article.textSha256,
      },
    })),
  };
}

export async function validateSummaryDataset(
  raw: unknown,
): Promise<EvalDataset<SummaryCaseInput, SummaryCaseReference, SummaryCaseCriteria>> {
  const dataset = await readDataset(raw);
  return toSummaryDataset(dataset);
}

export async function summaryPromptSha256(
  language: SummaryLanguage,
  tokenBudget: number,
  maxInputChars: number,
): Promise<string> {
  const userBuilder = language === "ru" ? buildUserMessage : buildEnglishUserMessage;
  return await sha256(JSON.stringify({
    promptId: `clipfeed.summary.${language}`,
    system: systems[language],
    user: userBuilder.toString(),
    retry: correctiveValidationMessage.toString(),
    spec: DEFAULT_STRICT_SPEC,
    language,
    tokenBudget,
    maxInputChars,
  }));
}

export async function createSummaryVariants(
  modelIds: string[],
  languages: SummaryLanguage[],
  options: { recentReplay?: boolean } = {},
): Promise<VariantSpec[]> {
  const selected = models.filter((model) => modelIds.includes(model.id));
  if (selected.length !== modelIds.length || !selected.length) {
    throw new Error("Unknown or duplicate model ID.");
  }
  if (
    !languages.length || new Set(languages).size !== languages.length ||
    languages.some((language) => !isSummaryLanguage(language))
  ) {
    throw new Error("Choose ru, en, or ru,en for languages.");
  }
  const tokenBudget = options.recentReplay ? DEFAULT_STRICT_SPEC.maxTokens : 4096;
  const maxInputChars = options.recentReplay ? MAX_TEXT_CHARS : 24_000;
  const variants: VariantSpec[] = [];
  for (const language of languages) {
    const promptSha256 = await summaryPromptSha256(language, tokenBudget, maxInputChars);
    for (const model of selected) {
      variants.push({
        id: `${model.id}:${language}`,
        name: `${model.name} · ${language.toUpperCase()}`,
        model: {
          id: model.id,
          name: model.name,
          provider: model.provider,
          protocol: model.protocol,
          inputPricePerMillion: model.inputPrice,
          outputPricePerMillion: model.outputPrice,
          ...(model.options ? { options: model.options } : {}),
        },
        prompt: {
          id: `clipfeed.summary.${language}`,
          version: SUMMARY_PROMPT_VERSION,
          sha256: promptSha256,
        },
        parameters: {
          language,
          tokenBudget,
          maxInputChars,
          strictSpec: true,
          ...(options.recentReplay
            ? { recentReplay: true, timeoutMs: SUMMARIZE_CALL_TIMEOUT_MS }
            : {}),
        },
        maxAttempts: 2,
      });
    }
  }
  return variants;
}

export function parseSummaryReply(
  raw: string,
  language: SummaryLanguage,
): AttemptOutcome<SummaryOutput> {
  if (language === "ru") {
    const parsed = parseSummaryJsonWithDiagnostics(raw);
    const validated = validateSummary(parsed.value, DEFAULT_STRICT_SPEC, parsed.diagnostics, false);
    if (!validated.ok) return { output: null, violations: validated.violations };
    const item = validated.value;
    return {
      output: {
        title: item.title_ru,
        tldr: item.tldr_ru,
        body: item.body_ru,
        bullets: item.bullets_ru,
      },
    };
  }
  const parsed = parseEnglishJsonWithDiagnostics(raw);
  const validated = validateEnglishFields(
    parsed.value,
    DEFAULT_STRICT_SPEC,
    parsed.diagnostics,
    false,
  );
  if (!validated.ok) return { output: null, violations: validated.violations };
  const item = validated.value;
  return {
    output: {
      title: item.title_en,
      tldr: item.tldr_en,
      body: item.body_en,
      bullets: item.bullets_en,
    },
  };
}

function languageOf(variant: VariantSpec): SummaryLanguage {
  const language = variant.parameters.language;
  if (!isSummaryLanguage(language)) {
    throw new Error(`Variant ${variant.id} has no valid summary language.`);
  }
  return language;
}

function summaryRequest(caseData: SummaryCase, variant: VariantSpec): SuiteRequest {
  const language = languageOf(variant);
  const budget = typeof variant.parameters.tokenBudget === "number"
    ? variant.parameters.tokenBudget
    : 4096;
  const maxInputChars = typeof variant.parameters.maxInputChars === "number"
    ? variant.parameters.maxInputChars
    : 24_000;
  const input = caseData.input.text.slice(0, maxInputChars);
  const user = language === "ru"
    ? buildUserMessage(caseData.input.title, input)
    : buildEnglishUserMessage(caseData.input.title, input);
  const timeoutMs = typeof variant.parameters.timeoutMs === "number"
    ? variant.parameters.timeoutMs
    : undefined;
  return {
    system: systems[language],
    user,
    maxTokens: budget,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  };
}

function validateReviewEntry(value: unknown): SummaryReview {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Summary review must be an object.");
  }
  const row = value as Record<string, unknown>;
  if (
    typeof row.articleId !== "string" || typeof row.modelId !== "string" ||
    !isSummaryLanguage(row.language) || !Array.isArray(row.coveredFactIndices) ||
    !row.coveredFactIndices.every((index) => Number.isInteger(index) && index >= 0) ||
    new Set(row.coveredFactIndices).size !== row.coveredFactIndices.length ||
    !Array.isArray(row.errors) ||
    !row.errors.every((error) => typeof error === "string" && error.trim())
  ) {
    throw new Error("Review has an invalid case, duplicate review, or invalid fact index.");
  }
  return {
    articleId: row.articleId,
    modelId: row.modelId,
    language: row.language,
    coveredFactIndices: row.coveredFactIndices as number[],
    errors: row.errors as string[],
  };
}

function findSummaryReview(
  caseData: SummaryCase,
  variant: VariantSpec,
  reviews: ReadonlyArray<unknown> | undefined,
): SummaryReview | null {
  if (!reviews) return null;
  const language = languageOf(variant);
  const matching = reviews.map(validateReviewEntry).filter((review) =>
    review.articleId === caseData.id && review.modelId === variant.model.id &&
    review.language === language
  );
  if (matching.length > 1) throw new Error("Duplicate review for the same case and variant.");
  const review = matching[0] ?? null;
  if (!review) return null;
  if (
    review.coveredFactIndices.some((index) => index >= caseData.reference.requiredFacts.length)
  ) {
    throw new Error("Review references a fact index outside the case reference.");
  }
  return review;
}

export const summaryMetricDefinitions: MetricDefinition[] = [
  {
    key: "factCoverage",
    label: "Required fact coverage",
    aggregation: "mean",
    format: "percent",
  },
  { key: "requiredFactsCovered", label: "Facts covered", aggregation: "sum" },
  { key: "requiredFactsTotal", label: "Facts labeled", aggregation: "sum" },
  { key: "materialErrors", label: "Material errors", aggregation: "sum" },
  { key: "tldrChars", label: "TL;DR characters", aggregation: "mean" },
  { key: "paragraphCount", label: "Paragraphs", aggregation: "mean" },
  { key: "bulletCount", label: "Bullets", aggregation: "mean" },
];

export const summarySuite: SuiteAdapter<
  SummaryCase,
  SummaryOutput,
  SummaryMetrics
> = {
  id: "clipfeed.summary",
  version: "1",
  metrics: summaryMetricDefinitions,
  validateDataset: validateSummaryDataset,
  buildRequest({ case: caseData, variant, attempt, previousAttempt }) {
    const base = summaryRequest(caseData, variant);
    if (attempt > 1 && previousAttempt?.violations.length) {
      return {
        ...base,
        user: correctiveValidationMessage(
          base.user,
          previousAttempt.violations,
          DEFAULT_STRICT_SPEC,
        ),
      };
    }
    return base;
  },
  evaluateReply({ variant, reply }) {
    return parseSummaryReply(reply.text, languageOf(variant));
  },
  shouldRetry({ attempt, maxAttempts }) {
    return attempt.number < maxAttempts && attempt.error === null &&
      attempt.violations.length > 0;
  },
  grade({ case: caseData, variant, output, reviews }) {
    if (!output) return null;
    const review = findSummaryReview(caseData, variant, reviews);
    const base: SummaryMetrics = {
      tldrChars: output.tldr.length,
      paragraphCount: output.body.length,
      bulletCount: output.bullets.length,
      factCoverage: null,
      requiredFactsCovered: null,
      requiredFactsTotal: null,
      materialErrors: null,
    };
    if (!review) return base;
    const total = caseData.reference.requiredFacts.length;
    const covered = review.coveredFactIndices.length;
    return {
      ...base,
      factCoverage: total > 0 ? covered / total : null,
      requiredFactsCovered: covered,
      requiredFactsTotal: total,
      materialErrors: review.errors.length,
    };
  },
};
