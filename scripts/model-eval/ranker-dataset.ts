import { fetchAllCandidates, SOURCES } from "../../packages/api/src/agent/sources.ts";
import type { Candidate } from "../../packages/api/src/agent/agent-types.ts";
import { loadCurationConfig } from "../../packages/api/src/agent/curation.ts";

export interface RankerCandidate extends Candidate {
  relevance: "relevant" | "not_relevant" | "uncertain" | null;
  topic: string | null;
  reviewNotes: string | null;
}

export interface RankerDataset {
  version: string;
  sampledAt: string;
  interests: string;
  pickCount: number;
  topicVocabulary: string[];
  sourceIds: string[];
  inputStage: "fresh-source-snapshot" | "production-filtered-pool";
  recentTitles?: string[];
  limitations: string[];
  candidates: RankerCandidate[];
}

const POOL_WINDOW_MS = 24 * 60 * 60 * 1000;
const POOL_CAP = 160;
const DEFAULT_PICK_COUNT = 15;

function candidateTime(candidate: Candidate): number | null {
  if (!candidate.publishedAt) return null;
  const time = Date.parse(candidate.publishedAt);
  return Number.isFinite(time) ? time : null;
}

function canonicalUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.hash = "";
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, "");
    url.pathname = url.pathname.replace(/\/$/, "");
    return url.toString();
  } catch {
    return raw;
  }
}

function parsePickCount(raw: string | undefined): number {
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 && value <= 20 ? value : DEFAULT_PICK_COUNT;
}

export async function createRankerDataset(
  candidates: Candidate[],
  now: Date,
  config: Pick<
    RankerDataset,
    "interests" | "pickCount" | "inputStage" | "limitations" | "recentTitles"
  >,
): Promise<RankerDataset> {
  if (!candidates.length) {
    throw new Error("The configured sources returned no eligible candidates.");
  }
  const sampledAt = now.toISOString();
  const sourceIds = SOURCES.map((source) => source.id);
  const fingerprint = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify({ config, sourceIds, candidates })),
  );
  const hash = Array.from(new Uint8Array(fingerprint), (byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return {
    ...config,
    version: `ranker-${sampledAt.slice(0, 10)}-${hash.slice(0, 12)}`,
    sampledAt,
    sourceIds,
    topicVocabulary: loadCurationConfig(SOURCES, config.pickCount).topicVocabulary,
    candidates: candidates.map((candidate) => ({
      ...candidate,
      relevance: null,
      topic: null,
      reviewNotes: null,
    })),
  };
}

export async function sampleRankerCandidates(
  now = new Date(),
  fetchCandidates = fetchAllCandidates,
): Promise<RankerDataset> {
  const snapshot = await fetchCandidates(SOURCES);
  const since = now.getTime() - POOL_WINDOW_MS;
  const seenUrls = new Set<string>();
  const candidates: Candidate[] = [];

  for (const candidate of snapshot.candidates) {
    const time = candidateTime(candidate);
    if (time !== null && time < since) continue;
    const url = canonicalUrl(candidate.url);
    if (seenUrls.has(url)) continue;
    seenUrls.add(url);
    candidates.push({ ...candidate, url });
  }

  candidates.sort((a, b) => (candidateTime(b) ?? 0) - (candidateTime(a) ?? 0));

  return await createRankerDataset(candidates.slice(0, POOL_CAP), now, {
    interests: Deno.env.get("INTEREST_TOPICS") ??
      "AI/LLMs and their engineering; computer hardware; Linux; software development; Cloudflare and edge computing; security; notable science/tech news",
    pickCount: parsePickCount(Deno.env.get("AGENT_DAILY_PICKS")),
    inputStage: "fresh-source-snapshot",
    limitations: [
      "This snapshot contains fresh feed and Hacker News candidates before ranking, including candidates that were not selected.",
      "It does not apply the production D1 existing-article check, learned/manual blocklists, robots policy, title/Jaccard deduplication, or semantic deduplication.",
      "Use the snapshot to compare ranking preferences only; do not interpret it as a complete simulation of the production selection pipeline.",
    ],
  });
}

export function validateRankerDataset(value: unknown): RankerDataset {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Ranker dataset must be an object.");
  }
  const dataset = value as Partial<RankerDataset>;
  if (
    typeof dataset.version !== "string" || typeof dataset.sampledAt !== "string" ||
    typeof dataset.interests !== "string" || typeof dataset.pickCount !== "number" ||
    !Number.isInteger(dataset.pickCount) || dataset.pickCount < 1 || dataset.pickCount > 20 ||
    !Array.isArray(dataset.sourceIds) || !Array.isArray(dataset.topicVocabulary) ||
    !Array.isArray(dataset.limitations) ||
    !["fresh-source-snapshot", "production-filtered-pool"].includes(dataset.inputStage ?? "") ||
    (dataset.inputStage === "production-filtered-pool" && !Array.isArray(dataset.recentTitles)) ||
    (dataset.recentTitles !== undefined &&
      (!Array.isArray(dataset.recentTitles) ||
        !dataset.recentTitles.every((title) => typeof title === "string"))) ||
    !Array.isArray(dataset.candidates) ||
    dataset.candidates.length === 0
  ) {
    throw new Error("Ranker dataset is missing required fields.");
  }
  const ids = new Set<string>();
  for (const candidate of dataset.candidates) {
    if (
      !candidate || typeof candidate.id !== "string" || ids.has(candidate.id) ||
      typeof candidate.sourceId !== "string" || typeof candidate.title !== "string" ||
      typeof candidate.url !== "string" || typeof candidate.snippet !== "string" ||
      !(candidate.relevance === null ||
        ["relevant", "not_relevant", "uncertain"].includes(candidate.relevance)) ||
      !(candidate.topic === null || dataset.topicVocabulary.includes(candidate.topic)) ||
      !(candidate.reviewNotes === null || typeof candidate.reviewNotes === "string")
    ) {
      throw new Error("Ranker dataset contains an invalid or duplicate candidate.");
    }
    ids.add(candidate.id);
  }
  return value as RankerDataset;
}
