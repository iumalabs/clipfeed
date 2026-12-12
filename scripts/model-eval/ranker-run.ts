import {
  buildRankPrompts,
  dedupStories,
  fallbackPicks,
  parseRankedItems,
  selectPicks,
} from "../../packages/api/src/agent/ranking.ts";
import type { RankPrompts } from "../../packages/api/src/agent/ranking.ts";
import type { SourceConfig } from "../../packages/api/src/agent/agent-types.ts";
import type { GatewayAccess } from "./providers.ts";
import { models, requestModel } from "./providers.ts";
import { type RankerDataset, validateRankerDataset } from "./ranker-dataset.ts";

export interface RankerModelResult {
  id: string;
  name: string;
  kind: "generative-ranker" | "decision-ranker" | "fallback";
  http: number;
  attempts: number | null;
  outputBudgets?: number[];
  elapsedMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  estimatedUsd: number | null;
  estimatedCostMethod: string;
  ranked: Array<{ id: string; topic: string; score: number | null }>;
  selectedIds: string[];
  composition: ReturnType<typeof selectPicks> | null;
  error: string | null;
}

export interface RankerRun {
  version: 2;
  createdAt: string;
  gateway: string;
  dataset: RankerDataset;
  models: RankerModelResult[];
}

const rankerModels = [
  { id: "@cf/cloudflare/clef-2", name: "Clef 2", inputPrice: 0.24 },
  { id: "@cf/cloudflare/clef", name: "Clef", inputPrice: 0.24 },
  { id: "@cf/cloudflare/clef-flash", name: "Clef Flash", inputPrice: 0.038 },
] as const;

const INITIAL_HAIKU_BUDGET = 400;
const TRUNCATED_HAIKU_RETRY_BUDGET = 1_200;

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function numeric(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function topicDescriptions(vocabulary: string[]): Record<string, string> {
  const descriptions: Record<string, string> = {
    ai: "Artificial intelligence, machine learning, and AI industry news.",
    hardware: "Computer hardware, chips, devices, and infrastructure.",
    linux: "Linux, open source operating systems, and related communities.",
    security: "Security research, vulnerabilities, incidents, and defense.",
    programming: "Software engineering, programming languages, and developer tools.",
    science: "Science and research, including notable technology-related discoveries.",
    business: "Technology companies, markets, policy, and industry developments.",
    other: "A relevant technology or science story outside the categories above.",
  };
  return Object.fromEntries(vocabulary.map((topic) => [topic, descriptions[topic] ?? topic]));
}

function clefQuestions(
  dataset: RankerDataset,
  candidates: RankerDataset["candidates"],
  vocabulary: string[],
): {
  state: string;
  questions: Record<string, unknown>;
  keys: Array<{ decision: string; id: string }>;
} {
  const questions: Record<string, unknown> = {};
  const keys = candidates.map((candidate, index) => {
    const decision = `candidate_${index + 1}`;
    questions[decision] = {
      type: "choice",
      instructions:
        `Choose one topic if candidate ${candidate.id} is a worthwhile, substantive item for this personal technology and science feed. Skip shopping guides, product roundups, and weak speculation.`,
      criteria: {
        ...topicDescriptions(vocabulary.filter((topic) => topic !== "other")),
        other:
          "Select this for a relevant technology or science story outside the listed categories.",
        skip: "Skip this candidate because it is irrelevant, low-value, or not substantive news.",
      },
    };
    return { decision, id: candidate.id };
  });
  const state = JSON.stringify({
    interests: dataset.interests,
    candidates: candidates.map(({ id, discoverySource, title, snippet }) => ({
      id,
      source: discoverySource,
      title,
      snippet,
    })),
  });
  return { state, questions, keys };
}

function answerProbability(value: unknown, vocabulary: string[]): number | null {
  const answer = obj(value);
  const probabilities = obj(answer.probabilities);
  const topicProbabilities = vocabulary.map((topic) => numeric(probabilities[topic]))
    .filter((score): score is number => score !== null);
  if (topicProbabilities.length) return topicProbabilities.reduce((sum, score) => sum + score, 0);
  if (answer.choice === "skip") {
    const confidence = numeric(answer.confidence);
    return confidence === null ? 0 : 1 - confidence;
  }
  if (typeof answer.choice === "string" && vocabulary.includes(answer.choice)) {
    return numeric(answer.confidence) ?? 1;
  }
  return null;
}

function answerTopic(value: unknown, vocabulary: string[]): string {
  const answer = obj(value);
  if (answer.choice === "skip") return "other";
  const probabilities = obj(answer.probabilities);
  if (typeof answer.choice === "string" && vocabulary.includes(answer.choice)) return answer.choice;
  let best = "other";
  let bestScore = -1;
  for (const topic of vocabulary) {
    const score = numeric(probabilities[topic]);
    if (score !== null && score > bestScore) {
      best = topic;
      bestScore = score;
    }
  }
  return best;
}

async function runClef(
  access: GatewayAccess,
  dataset: RankerDataset,
  model: (typeof rankerModels)[number],
  prompts: RankPrompts,
  fetcher: typeof fetch,
): Promise<RankerModelResult> {
  const started = performance.now();
  const vocabulary = prompts.topicVocabulary;
  let http = 0;
  let attempts = 0;
  let decisions = 0;
  let inputTokenTotal = 0;
  let hasUsage = false;
  let error: string | null = null;
  let composition: RankerModelResult["composition"] = null;
  const rows: Array<{ id: string; topic: string; score: number; index: number }> = [];
  const batchSize = 20;
  for (let offset = 0; offset < dataset.candidates.length; offset += batchSize) {
    const batch = dataset.candidates.slice(offset, offset + batchSize);
    const payload = clefQuestions(dataset, batch, vocabulary);
    attempts++;
    try {
      const response = await fetcher(
        `https://api.cloudflare.com/client/v4/accounts/${
          encodeURIComponent(access.account)
        }/ai/run/${model.id}`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${access.token}`,
            "content-type": "application/json",
            "cf-aig-gateway-id": access.gateway,
            "cf-aig-skip-cache": "true",
            "cf-aig-collect-log-payload": "false",
          },
          body: JSON.stringify({ state: payload.state, questions: payload.questions }),
          signal: AbortSignal.timeout(180_000),
        },
      );
      http = response.status;
      if (!response.ok) {
        error = `Cloudflare inference failed (HTTP ${http}) for candidates ${offset + 1}-${
          offset + batch.length
        }.`;
        break;
      }
      const responseBody = obj(await response.json());
      const result = obj(responseBody.result ?? responseBody);
      const answers = obj(result.answers);
      const usage = obj(result.usage);
      const batchInputTokens = numeric(usage.input_tokens);
      if (batchInputTokens !== null) {
        inputTokenTotal += batchInputTokens;
        hasUsage = true;
      }
      for (const [index, key] of payload.keys.entries()) {
        const answer = answers[key.decision];
        const score = answerProbability(answer, vocabulary);
        if (score === null) continue;
        decisions++;
        if (obj(answer).choice === "skip") continue;
        rows.push({
          id: key.id,
          topic: answerTopic(answer, vocabulary),
          score,
          index: offset + index,
        });
      }
    } catch {
      error = `Cloudflare inference request failed for candidates ${offset + 1}-${
        offset + batch.length
      }.`;
      break;
    }
  }
  if (!error && decisions !== dataset.candidates.length) {
    error = `Clef returned decisions for ${decisions} of ${dataset.candidates.length} candidates.`;
  }
  rows.sort((a, b) => b.score - a.score || a.index - b.index);
  const ranked = rows.slice(0, prompts.maxItems).map(({ id, topic, score }) => ({
    id,
    topic,
    score,
  }));
  if (!error) {
    composition = selectPicks(
      ranked.map(({ id, topic }) => ({ id, topic })),
      dataset.candidates,
      prompts.selectionConfig,
      dataset.pickCount,
      dataset.recentTitles,
    );
  }
  const elapsedMs = Math.round(performance.now() - started);
  const estimatedUsd = hasUsage ? inputTokenTotal * model.inputPrice / 1_000_000 : null;
  return {
    id: model.id,
    name: model.name,
    kind: "decision-ranker",
    http,
    attempts,
    elapsedMs,
    inputTokens: hasUsage ? inputTokenTotal : null,
    outputTokens: null,
    estimatedUsd,
    estimatedCostMethod:
      `Reported input tokens at $${model.inputPrice} per million; excludes output and unreported usage.`,
    ranked,
    selectedIds: composition?.picks ?? [],
    composition,
    error,
  };
}

export async function runRankerEval(
  access: GatewayAccess,
  rawDataset: unknown,
  fetcher: typeof fetch = fetch,
): Promise<RankerRun> {
  const dataset = validateRankerDataset(rawDataset);
  const sources: SourceConfig[] = dataset.sourceIds.map((id) => ({ id, type: "rss" }));
  const prompts = buildRankPrompts(
    dataset.interests,
    dataset.candidates,
    sources,
    dataset.pickCount,
  );
  const baseline = models.find((model) => model.id === "anthropic/claude-haiku-5.5");
  if (!baseline) {
    throw new Error("The Haiku 5.5 reference model is not configured in the eval runner.");
  }
  const reference = {
    ...baseline,
    // Haiku 5.5 enables adaptive thinking by default and counts it against max_tokens.
    options: { ...baseline.options, thinking: { type: "disabled" } },
  };

  const started = performance.now();
  let baselineHttp = 0;
  const outputBudgets: number[] = [];
  let budget = INITIAL_HAIKU_BUDGET;
  let inputTokens = 0;
  let outputTokens = 0;
  let estimatedUsd = 0;
  let hasUsage = false;
  let lastError: string | null = null;
  let rankedItems: ReturnType<typeof parseRankedItems> = null;
  const validIds = new Set(dataset.candidates.map((candidate) => candidate.id));
  for (let attempt = 0; attempt < 2; attempt++) {
    outputBudgets.push(budget);
    try {
      const reply = await requestModel(
        access,
        reference,
        prompts.system,
        prompts.user,
        budget,
        fetcher,
      );
      baselineHttp = 200;
      if (reply.inputTokens !== null && reply.outputTokens !== null) {
        inputTokens += reply.inputTokens;
        outputTokens += reply.outputTokens;
        estimatedUsd += reply.estimatedUsd ?? 0;
        hasUsage = true;
      }
      rankedItems = parseRankedItems(
        reply.text,
        validIds,
        prompts.topicVocabulary,
        prompts.maxItems,
      );
      if (rankedItems) break;
      const truncated = reply.outputTokens !== null && reply.outputTokens >= budget;
      lastError = truncated
        ? `Haiku reached the ${budget}-token limit without a complete ranked list.`
        : "Haiku returned no valid ranked list.";
      if (truncated) budget = TRUNCATED_HAIKU_RETRY_BUDGET;
    } catch (error) {
      lastError = error instanceof Error ? error.message : "Inference failed.";
    }
  }
  const composition = rankedItems
    ? selectPicks(
      rankedItems,
      dataset.candidates,
      prompts.selectionConfig,
      dataset.pickCount,
      dataset.recentTitles,
    )
    : null;
  const baselineResult: RankerModelResult = {
    id: baseline.id,
    name: "Haiku 5.5 ranker reference (thinking off)",
    kind: "generative-ranker",
    http: baselineHttp,
    attempts: outputBudgets.length,
    outputBudgets,
    elapsedMs: Math.round(performance.now() - started),
    inputTokens: hasUsage ? inputTokens : null,
    outputTokens: hasUsage ? outputTokens : null,
    estimatedUsd: hasUsage ? estimatedUsd : null,
    estimatedCostMethod:
      "Reported input and output tokens at the Haiku 5.5 catalog prices across attempts.",
    ranked: rankedItems?.map((item) => ({ id: item.id, topic: item.topic, score: null })) ?? [],
    selectedIds: composition?.picks ?? [],
    composition,
    error: rankedItems ? null : lastError,
  };

  const fallbackStarted = performance.now();
  const fallback: RankerModelResult = {
    id: "deterministic-fallback",
    name: "Deterministic fallback",
    kind: "fallback",
    http: 0,
    attempts: 0,
    inputTokens: 0,
    outputTokens: 0,
    estimatedUsd: 0,
    estimatedCostMethod: "No inference. Excludes the cost of any failed model calls.",
    ranked: [],
    selectedIds: dedupStories(
      fallbackPicks(dataset.candidates, dataset.pickCount),
      dataset.candidates,
      dataset.pickCount,
      dataset.recentTitles,
    ),
    composition: null,
    elapsedMs: Math.round(performance.now() - fallbackStarted),
    error: null,
  };
  const decisionResults = await Promise.all(
    rankerModels.map((model) => runClef(access, dataset, model, prompts, fetcher)),
  );
  return {
    version: 2,
    createdAt: new Date().toISOString(),
    gateway: access.gateway,
    dataset,
    models: [baselineResult, fallback, ...decisionResults],
  };
}
