import {
  buildEnglishSystemPrompt,
  buildEnglishUserMessage,
  buildSystemPrompt,
  buildUserMessage,
  correctiveValidationMessage,
  DEFAULT_STRICT_SPEC,
  parseEnglishJsonWithDiagnostics,
  parseSummaryJsonWithDiagnostics,
  validateEnglishFields,
  validateSummary,
} from "../../packages/api/src/pipeline/summarize.ts";
import { type EvalArticle, type EvalDataset, sha256 } from "./dataset.ts";
import { type ModelReply, models } from "./providers.ts";

export type Language = "ru" | "en";
type Model = typeof models[number];
type Infer = (model: Model, system: string, user: string, budget: number) => Promise<ModelReply>;
type Summary = { title: string; tldr: string; body: string[]; bullets: string[] };

export interface Attempt {
  elapsedMs: number;
  reply?: ModelReply;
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
}

function parse(raw: string, language: Language): { summary?: Summary; violations?: string[] } {
  if (language === "ru") {
    const parsed = parseSummaryJsonWithDiagnostics(raw);
    const validated = validateSummary(parsed.value, DEFAULT_STRICT_SPEC, parsed.diagnostics, false);
    if (!validated.ok) return { violations: validated.violations };
    const item = validated.value;
    return {
      summary: {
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
  if (!validated.ok) return { violations: validated.violations };
  const item = validated.value;
  return {
    summary: {
      title: item.title_en,
      tldr: item.tldr_en,
      body: item.body_en,
      bullets: item.bullets_en,
    },
  };
}

async function attempt(
  infer: Infer,
  model: Model,
  language: Language,
  user: string,
  budget: number,
): Promise<Attempt> {
  const start = performance.now();
  try {
    const reply = await infer(model, systems[language], user, budget);
    return {
      elapsedMs: Math.round(performance.now() - start),
      reply,
      ...parse(reply.text, language),
    };
  } catch (error) {
    return {
      elapsedMs: Math.round(performance.now() - start),
      error: error instanceof Error ? error.message : "Inference failed.",
    };
  }
}

const systems = {
  ru: buildSystemPrompt(DEFAULT_STRICT_SPEC),
  en: buildEnglishSystemPrompt(DEFAULT_STRICT_SPEC),
};

async function evaluateCase(
  article: EvalArticle,
  language: Language,
  model: Model,
  infer: Infer,
  budget: number,
  maxInputChars: number,
): Promise<EvalCase> {
  const input = article.text.slice(0, maxInputChars);
  const user = language === "ru"
    ? buildUserMessage(article.title, input)
    : buildEnglishUserMessage(article.title, input);
  const first = await attempt(infer, model, language, user, budget);
  const attempts = [first];
  if (first.violations?.length) {
    const correction = correctiveValidationMessage(user, first.violations, DEFAULT_STRICT_SPEC);
    attempts.push(await attempt(infer, model, language, correction, budget));
  }
  return { articleId: article.id, modelId: model.id, language, attempts };
}

export async function runEval(
  dataset: EvalDataset,
  modelIds: string[],
  languages: Language[],
  infer: Infer,
): Promise<EvalRun> {
  const selected = models.filter((model) => modelIds.includes(model.id));
  if (selected.length !== modelIds.length || !selected.length) {
    throw new Error("Unknown or duplicate model ID.");
  }
  const tokenBudget = 4096;
  const maxInputChars = 24_000;
  const report: EvalRun = {
    version: 1,
    createdAt: new Date().toISOString(),
    dataset,
    promptSha256: await sha256(
      JSON.stringify({
        systems,
        user: buildUserMessage.toString(),
        englishUser: buildEnglishUserMessage.toString(),
        retry: correctiveValidationMessage.toString(),
        spec: DEFAULT_STRICT_SPEC,
        tokenBudget,
        maxInputChars,
      }),
    ),
    tokenBudget,
    maxInputChars,
    inputCapAppliedTo:
      dataset.articles.filter((article) => article.text.length > maxInputChars).length,
    models: selected,
    cases: [],
  };
  for (const article of dataset.articles) {
    for (const language of languages) {
      for (const model of selected) {
        report.cases.push(
          await evaluateCase(article, language, model, infer, tokenBudget, maxInputChars),
        );
      }
    }
  }
  return report;
}
