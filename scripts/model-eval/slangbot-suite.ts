// Example product-owned SlangBot text suite adapter. It only imports the
// shared evaluation package — never ClipFeed prompts, parsers or types —
// and demonstrates that the same runner/run format serves sibling services.

import {
  type AttemptOutcome,
  type EvalCase,
  type EvalDataset,
  type MetricDefinition,
  type Metrics,
  type SuiteAdapter,
  type VariantSpec,
} from "../../packages/eval/src/mod.ts";
import { sha256 } from "../../packages/eval/src/util.ts";

export interface SlangBotEntryInput {
  phrase: string;
  context: string;
}

export interface SlangBotEntryReference {
  entry: string;
  translation: string;
  keywords: string[];
}

export interface SlangBotEntryCriteria {
  locale: string;
  maxChars: number;
}

export interface SlangBotEntryOutput {
  entry: string;
  definition: string;
  translation: string;
  examples: string[];
}

export type SlangBotEntryCase = EvalCase<
  SlangBotEntryInput,
  SlangBotEntryReference,
  SlangBotEntryCriteria
>;

export type SlangBotEntryMetrics = Metrics;

export interface SlangBotDatasetEntry {
  id: string;
  phrase: string;
  context: string;
  locale: string;
  maxChars: number;
  expected: {
    entry: string;
    translation: string;
    keywords: string[];
  };
}

export interface SlangBotDataset {
  version: string;
  sampledAt: string;
  entries: SlangBotDatasetEntry[];
}

export const SLANGBOT_PROMPT_ID = "slangbot.entry.lookup";
export const SLANGBOT_PROMPT_VERSION = "v1";

const SLANGBOT_SYSTEM_PROMPT =
  "You are SlangBot, a concise slang dictionary. Return JSON only with keys " +
  '"entry" (string), "definition" (string), "translation" (string), and "examples" ' +
  "(array of strings). Keep the entry within the requested character limit and use " +
  "only the provided context; do not invent citations.";

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export function validateSlangBotDataset(raw: unknown): SlangBotDataset {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("SlangBot dataset must be an object.");
  }
  const value = raw as Record<string, unknown>;
  if (!nonempty(value.version) || !nonempty(value.sampledAt) || !Array.isArray(value.entries)) {
    throw new Error("SlangBot dataset must have a version, sampledAt and entries.");
  }
  if (!value.entries.length) throw new Error("SlangBot dataset must contain at least one entry.");
  const ids = new Set<string>();
  const entries: SlangBotDatasetEntry[] = value.entries.map((rawEntry) => {
    const entry = object(rawEntry);
    const expected = object(entry.expected);
    if (
      !nonempty(entry.id) || ids.has(entry.id) || !nonempty(entry.phrase) ||
      !nonempty(entry.context) || !nonempty(entry.locale) ||
      typeof entry.maxChars !== "number" || !Number.isInteger(entry.maxChars) ||
      entry.maxChars < 1 || !nonempty(expected.entry) || !nonempty(expected.translation) ||
      !Array.isArray(expected.keywords) || !expected.keywords.every(nonempty)
    ) {
      throw new Error("SlangBot dataset contains an invalid or duplicate entry.");
    }
    ids.add(entry.id);
    return {
      id: entry.id,
      phrase: entry.phrase,
      context: entry.context,
      locale: entry.locale,
      maxChars: entry.maxChars,
      expected: {
        entry: expected.entry,
        translation: expected.translation,
        keywords: expected.keywords as string[],
      },
    };
  });
  return { version: value.version, sampledAt: value.sampledAt, entries };
}

export function toSlangBotEvalDataset(
  dataset: SlangBotDataset,
): EvalDataset<SlangBotEntryInput, SlangBotEntryReference, SlangBotEntryCriteria> {
  return {
    version: dataset.version,
    metadata: { sampledAt: dataset.sampledAt },
    cases: dataset.entries.map((entry) => ({
      id: entry.id,
      input: { phrase: entry.phrase, context: entry.context },
      reference: {
        entry: entry.expected.entry,
        translation: entry.expected.translation,
        keywords: entry.expected.keywords,
      },
      criteria: { locale: entry.locale, maxChars: entry.maxChars },
    })),
  };
}

export async function slangBotPromptSha256(): Promise<string> {
  return await sha256(JSON.stringify({
    promptId: SLANGBOT_PROMPT_ID,
    version: SLANGBOT_PROMPT_VERSION,
    system: SLANGBOT_SYSTEM_PROMPT,
    userTemplate:
      "Phrase: {{phrase}}\nContext: {{context}}\nLocale: {{locale}}\nMax entry chars: {{maxChars}}",
  }));
}

export async function createSlangBotVariants(
  modelSpecs: Array<VariantSpec["model"]>,
): Promise<VariantSpec[]> {
  if (!modelSpecs.length) throw new Error("Select at least one model.");
  const promptSha256 = await slangBotPromptSha256();
  const seen = new Set<string>();
  return modelSpecs.map((model) => {
    if (seen.has(model.id)) throw new Error(`Duplicate model ID: ${model.id}.`);
    seen.add(model.id);
    return {
      id: `slangbot-entry:${model.id}`,
      name: `${model.name ?? model.id} · SlangBot entry`,
      model,
      prompt: {
        id: SLANGBOT_PROMPT_ID,
        version: SLANGBOT_PROMPT_VERSION,
        sha256: promptSha256,
      },
      parameters: { localeMode: "per-case", responseFormat: "json" },
      maxAttempts: 1,
    };
  });
}

function stripFences(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("```")) return trimmed;
  return trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
}

export function parseSlangBotEntryReply(raw: string): AttemptOutcome<SlangBotEntryOutput> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripFences(raw));
  } catch {
    return { output: null, violations: ["Response is not valid JSON."] };
  }
  const row = object(parsed);
  const violations: string[] = [];
  if (!nonempty(row.entry)) violations.push("Missing entry.");
  if (!nonempty(row.definition)) violations.push("Missing definition.");
  if (!nonempty(row.translation)) violations.push("Missing translation.");
  if (
    row.examples !== undefined &&
    (!Array.isArray(row.examples) || !row.examples.every((example) => typeof example === "string"))
  ) {
    violations.push("Examples must be an array of strings.");
  }
  if (violations.length) return { output: null, violations };
  return {
    output: {
      entry: (row.entry as string).trim(),
      definition: (row.definition as string).trim(),
      translation: (row.translation as string).trim(),
      examples: Array.isArray(row.examples) ? row.examples as string[] : [],
    },
  };
}

function normalized(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export const slangBotMetricDefinitions: MetricDefinition[] = [
  { key: "entryMatch", label: "Entry match", aggregation: "mean", format: "percent" },
  { key: "translationMatch", label: "Translation match", aggregation: "mean", format: "percent" },
  { key: "keywordCoverage", label: "Keyword coverage", aggregation: "mean", format: "percent" },
  { key: "withinCharLimit", label: "Within char limit", aggregation: "mean", format: "percent" },
  { key: "exampleCount", label: "Example count", aggregation: "mean" },
];

export const slangBotEntrySuite: SuiteAdapter<
  SlangBotEntryCase,
  SlangBotEntryOutput,
  SlangBotEntryMetrics
> = {
  id: "slangbot.entry",
  version: "1",
  metrics: slangBotMetricDefinitions,
  validateDataset(raw) {
    return toSlangBotEvalDataset(validateSlangBotDataset(raw));
  },
  buildRequest({ case: caseData }) {
    const user = [
      `Phrase: ${caseData.input.phrase}`,
      `Context: ${caseData.input.context}`,
      `Locale: ${caseData.criteria.locale}`,
      `Max entry chars: ${caseData.criteria.maxChars}`,
    ].join("\n");
    return { system: SLANGBOT_SYSTEM_PROMPT, user, maxTokens: 700 };
  },
  evaluateReply({ reply }) {
    return parseSlangBotEntryReply(reply.text);
  },
  shouldRetry() {
    return false;
  },
  grade({ case: caseData, output }) {
    if (!output) return null;
    const haystack = normalized(
      `${output.entry} ${output.definition} ${output.translation} ${output.examples.join(" ")}`,
    );
    const keywords = caseData.reference.keywords;
    const hits = keywords.filter((keyword) => haystack.includes(normalized(keyword))).length;
    return {
      entryMatch: normalized(output.entry) === normalized(caseData.reference.entry) ? 1 : 0,
      translationMatch:
        normalized(output.translation) === normalized(caseData.reference.translation) ? 1 : 0,
      keywordCoverage: keywords.length ? hits / keywords.length : null,
      withinCharLimit: output.entry.length <= caseData.criteria.maxChars ? 1 : 0,
      exampleCount: output.examples.length,
    };
  },
};

export const SAMPLE_SLANGBOT_DATASET: SlangBotDataset = {
  version: "slangbot-entry-fixture-v1",
  sampledAt: "2026-12-14T00:00:00.000Z",
  entries: [
    {
      id: "entry-rizz",
      phrase: "rizz",
      context: "Teen slang, short for charisma; used to describe charm or flirting skill.",
      locale: "en-US",
      maxChars: 200,
      expected: {
        entry: "rizz",
        translation: "обаяние, харизма",
        keywords: ["charisma", "charm"],
      },
    },
    {
      id: "entry-ghostlighting",
      phrase: "ghostlighting",
      context: "Dating slang combining ghosting with gaslighting after a relationship ends.",
      locale: "en-US",
      maxChars: 240,
      expected: {
        entry: "ghostlighting",
        translation: "исчезнуть и сделать вид, что всё в порядке",
        keywords: ["ghosting", "gaslighting"],
      },
    },
  ],
};
