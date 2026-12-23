import "../env.d.ts";
import type { Candidate, SourceConfig } from "./agent-types.ts";
import { requestGatewayText, resolveChatModel } from "../pipeline/ai-gateway.ts";
import { normalizeAiChatResponse } from "../pipeline/ai-response.ts";
import { stripJsonFences, SUMMARIZE_CALL_TIMEOUT_MS, withTimeout } from "../pipeline/summarize.ts";
import { findRecentTitles } from "../articles/db.ts";
import { titleSimilarity } from "../lib/title-similarity.ts";
import { loadCurationConfig } from "./curation.ts";
import { domainMatchesAny } from "./domain-block.ts";
import { hostname } from "../lib/url-host.ts";

export const DEFAULT_AGENT_DAILY_PICKS = 20;
export const CLEF_FLASH_RANKER_MODEL = "@cf/cloudflare/clef-flash";
const CLEF_FLASH_REQUEST_MODEL = "clef-flash";
const CLEF_RANK_BATCH_SIZE = 20;
const MIN_AGENT_DAILY_PICKS = 1;
const MAX_AGENT_DAILY_PICKS = 20;
const RANK_MAX_TOKENS = 400;
const RANK_BACKFILL_MAX_TOKENS = 650;

// Hard rules the model is asked for AND that post-parse enforcement below
// re-checks — never trust the model to count. MAX_PICKS_PER_SOURCE keeps one
// loud source from crowding out everything else in a 10-pick day;
// MIN_TOPIC_DIVERSITY is prompt-only (the model has to reason about topic
// coverage from the interest list — there's no per-candidate topic field to
// mechanically re-check against).
export const MAX_PICKS_PER_SOURCE = 2;
const MIN_TOPIC_DIVERSITY = 3;

// A live incident: two picks covered the exact same Kimi/Moonshot story from
// two different outlets, under different URLs (so the URL-based dedupe in
// agent-pool.ts never saw a collision). STORY_SIMILARITY_THRESHOLD is the
// token-set Jaccard cutoff dedupStories()/selectPicks() below use to catch
// this, via the shared titleSimilarity() util (see title-similarity.ts —
// also used by agent-pool.ts's pre-scrape pool dedup, Task 24) — tuned
// against real paraphrased ru/en title pairs (see ranking_test.ts), not just
// exact duplicates. RECENT_STORY_WINDOW_MS bounds how far back the
// against-DB check looks: yesterday's story from another outlet still
// shouldn't get re-picked today.
export const STORY_SIMILARITY_THRESHOLD = 0.5;
const RECENT_STORY_WINDOW_MS = 48 * 60 * 60 * 1000;

export function loadRankingRecentTitles(db: D1Database, now: Date): Promise<string[]> {
  return findRecentTitles(db, new Date(now.getTime() - RECENT_STORY_WINDOW_MS).toISOString());
}

// Task 33 §4: the model is asked to rank (and label with a topic) more
// items than will actually be picked — 2x the daily pick count, capped at
// 24 — so the deterministic selection step below (priority sources, then
// topic quotas, then general fill) has real candidates to draw from beyond
// the model's own top-N, without a second LLM call.
const RANKED_LIST_MULTIPLIER = 2;
const MAX_RANKED_ITEMS = 24;

export function maxRankedItems(pickCount: number): number {
  return Math.min(pickCount * RANKED_LIST_MULTIPLIER, MAX_RANKED_ITEMS);
}

// [vars] AGENT_DAILY_PICKS is a string (like SUMMARY_BODY_TARGET_CHARS
// elsewhere) so a bad override (missing, non-numeric, outside [1, 20])
// degrades to the default instead of asking the model for a nonsensical
// pick count. Only warns when a value was actually set but rejected.
export function parseAgentDailyPicks(raw: string | undefined): number {
  const trimmed = (raw ?? "").trim();
  if (trimmed === "") return DEFAULT_AGENT_DAILY_PICKS;
  const n = Number(trimmed);
  if (
    !Number.isFinite(n) || n < MIN_AGENT_DAILY_PICKS || n > MAX_AGENT_DAILY_PICKS
  ) {
    console.warn(JSON.stringify({
      event: "agent_daily_picks_invalid",
      raw: trimmed,
      fallback: DEFAULT_AGENT_DAILY_PICKS,
    }));
    return DEFAULT_AGENT_DAILY_PICKS;
  }
  return Math.round(n);
}

// Dedicated Hacker News feed limit — independent of AGENT_DAILY_PICKS so
// HN stories the main ranker doesn't choose are still summarized for the
// HN-only view. 0 disables the dedicated HN selection entirely; the upper
// bound matches fetchHackerNewsCandidates's STORY_COUNT.
export const DEFAULT_AGENT_HN_DAILY_PICKS = 10;
const MIN_AGENT_HN_DAILY_PICKS = 0;
const MAX_AGENT_HN_DAILY_PICKS = 30;
export const HACKER_NEWS_SOURCE_ID = "hn";

export function parseAgentHnDailyPicks(raw: string | undefined): number {
  const trimmed = (raw ?? "").trim();
  if (trimmed === "") return DEFAULT_AGENT_HN_DAILY_PICKS;
  const n = Number(trimmed);
  if (
    !Number.isFinite(n) || n < MIN_AGENT_HN_DAILY_PICKS || n > MAX_AGENT_HN_DAILY_PICKS
  ) {
    console.warn(JSON.stringify({
      event: "agent_hn_daily_picks_invalid",
      raw: trimmed,
      fallback: DEFAULT_AGENT_HN_DAILY_PICKS,
    }));
    return DEFAULT_AGENT_HN_DAILY_PICKS;
  }
  return Math.round(n);
}

// Selects Hacker News candidates for the dedicated HN feed without asking
// the main ranker — candidates are already newest-first (buildCandidatePool)
// and pool-deduped, so this just takes the first `pickCount` that don't
// duplicate a story already selected by the main feed (or an earlier HN
// pick). Keeps the HN quota accounting separate from AGENT_DAILY_PICKS.
export function selectHackerNewsPicks(
  candidates: Candidate[],
  pickCount: number,
  excludedTitles: readonly string[] = [],
  sourceId: string = HACKER_NEWS_SOURCE_ID,
): string[] {
  if (pickCount <= 0) return [];
  const keptTitles: string[] = [...excludedTitles];
  const picks: string[] = [];
  for (const candidate of candidates) {
    if (picks.length >= pickCount) break;
    if (candidate.sourceId !== sourceId) continue;
    if (
      keptTitles.some((title) =>
        titleSimilarity(title, candidate.title) >= STORY_SIMILARITY_THRESHOLD
      )
    ) continue;
    keptTitles.push(candidate.title);
    picks.push(candidate.id);
  }
  return picks;
}

function buildRankSystemPrompt(
  pickCount: number,
  maxItems: number,
  topicVocabulary: readonly string[],
  backfill = false,
): string {
  const vocab = topicVocabulary.length > 0 ? topicVocabulary : ["other"];
  const task = backfill
    ? `Fill up to ${pickCount} open slots in a personal news feed. Return up to ${maxItems} ` +
      `remaining candidates, best first, that independently merit inclusion given the user's interests. ` +
      `Keep the same relevance and substance bar and skip stories already selected. ` +
      `Return [] if none qualify. HARD RULES: ` +
      `(a) candidates may share a source; the downstream selector handles source diversity; `
    : `You rank news for a personal feed. A downstream selection step will pick the final ` +
      `${pickCount} items, applying variety rules you can't see — so return a RANKED list of up ` +
      `to ${maxItems} good items, best first, not just your top ${pickCount}. HARD RULES: ` +
      `(a) at most ${MAX_PICKS_PER_SOURCE} items per source; `;
  return task +
    `(b) cover at least ${MIN_TOPIC_DIVERSITY} distinct topic areas from the interest list when the pool allows; ` +
    `(c) prefer substantive reporting over link-posts and speculation; ` +
    `(d) never rank two items covering the same story/event highly — pick the most substantive one and omit the rest; ` +
    `(e) exclude shopping buying-guides, "best X" / "top N" product roundups, and multi-product ` +
    `price-comparison listicles — these are not news even when framed as reviews. ` +
    `Respond ONLY with a JSON array of up to ${maxItems} objects, best-first, each shaped ` +
    `{"i": "<candidate id>", "topic": "<one of: ${vocab.join(", ")}>"}.`;
}

function buildRankUserMessage(interests: string, candidates: Candidate[]): string {
  const lines = candidates.map(
    (c) => `${c.id} | ${c.discoverySource} | ${c.title} | ${c.snippet}`,
  );
  return `Interests: ${interests}\n\nCandidates:\n${lines.join("\n")}`;
}

export interface RankedItem {
  id: string;
  topic: string;
}

export interface ClefRankPayload {
  state: string;
  questions: Record<string, unknown>;
  keys: Array<{ decision: string; id: string }>;
}

export interface ClefRankDecision {
  id: string;
  topic: string;
  score: number;
  index: number;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function numeric(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function clefTopicCriteria(vocabulary: readonly string[]): Record<string, string> {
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
  return {
    ...Object.fromEntries(vocabulary.map((topic) => [topic, descriptions[topic] ?? topic])),
    other: descriptions.other,
    skip: "Skip this candidate because it is irrelevant, low-value, or not substantive news.",
  };
}

// Translates the ranking task into one bounded choice question per candidate
// for Cloudflare's Clef decision model. Candidate text is passed as state so
// the same prompt-injection framing as the chat prompt applies to the data.
export function buildClefRankPayload(
  interests: string,
  candidates: Candidate[],
  topicVocabulary: readonly string[],
  selectedTitles: readonly string[] = [],
): ClefRankPayload {
  const vocabulary = topicVocabulary.length > 0 ? topicVocabulary : ["other"];
  const criteria = clefTopicCriteria(vocabulary);
  const questions: Record<string, unknown> = {};
  const keys = candidates.map((candidate, index) => {
    const decision = `candidate_${index + 1}`;
    questions[decision] = {
      type: "choice",
      instructions:
        `Choose one topic if candidate ${candidate.id} is a worthwhile, substantive item for this personal technology and science feed. Skip shopping guides, product roundups, and weak speculation.` +
        (selectedTitles.length
          ? ` Skip candidates that duplicate these already selected stories: ${
            JSON.stringify(selectedTitles)
          }.`
          : ""),
      criteria,
    };
    return { decision, id: candidate.id };
  });
  const state = JSON.stringify({
    interests,
    ...(selectedTitles.length ? { alreadySelectedTitles: selectedTitles } : {}),
    candidates: candidates.map(({ id, discoverySource, title, snippet }) => ({
      id,
      source: discoverySource,
      title,
      snippet,
    })),
  });
  return { state, questions, keys };
}

function clefAnswerScore(value: unknown, vocabulary: readonly string[]): number | null {
  const answer = record(value);
  const probabilities = record(answer.probabilities);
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

function clefAnswerTopic(value: unknown, vocabulary: readonly string[]): string {
  const answer = record(value);
  if (answer.choice === "skip") return "other";
  if (typeof answer.choice === "string" && vocabulary.includes(answer.choice)) return answer.choice;
  const probabilities = record(answer.probabilities);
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

function parseClefResultPayload(raw: unknown): Record<string, unknown> | null {
  const normalized = normalizeAiChatResponse(raw);
  const parsed = normalized.parsed ??
    (() => {
      if (!normalized.text) return null;
      try {
        return JSON.parse(stripJsonFences(normalized.text));
      } catch {
        return null;
      }
    })();
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  return parsed as Record<string, unknown>;
}

// Requires one valid decision for every candidate in the batch. Any missing
// or malformed answer invalidates the whole batch so rankCandidates can retry
// and fall back deterministically instead of ranking an incomplete pool.
export function parseClefRankPayload(
  raw: unknown,
  keys: ClefRankPayload["keys"],
  vocabulary: readonly string[],
): ClefRankDecision[] | null {
  const payload = parseClefResultPayload(raw);
  const answers = record(payload?.answers);
  if (!payload || Object.keys(answers).length < keys.length) return null;
  const rows: ClefRankDecision[] = [];
  for (const [index, key] of keys.entries()) {
    const answer = answers[key.decision];
    if (!answer || typeof answer !== "object" || Array.isArray(answer)) return null;
    const answerRecord = record(answer);
    const choice = typeof answerRecord.choice === "string" ? answerRecord.choice : null;
    const score = clefAnswerScore(answerRecord, vocabulary);
    if (choice === null || score === null) return null;
    if (choice === "skip") continue;
    rows.push({
      id: key.id,
      topic: clefAnswerTopic(answerRecord, vocabulary),
      score,
      index,
    });
  }
  return rows;
}

export interface RankPrompts {
  system: string;
  user: string;
  maxItems: number;
  topicVocabulary: string[];
  selectionConfig: CurationSelectionConfig;
}

export function buildRankPrompts(
  interests: string,
  candidates: Candidate[],
  sources: readonly SourceConfig[],
  pickCount: number,
): RankPrompts {
  const curationConfig = loadCurationConfig(sources, pickCount);
  const maxItems = maxRankedItems(pickCount);
  return {
    system: buildRankSystemPrompt(pickCount, maxItems, curationConfig.topicVocabulary),
    user: buildRankUserMessage(interests, candidates),
    maxItems,
    topicVocabulary: curationConfig.topicVocabulary,
    selectionConfig: {
      topicQuotas: curationConfig.topicQuotas,
      prioritySources: curationConfig.prioritySources,
      preferredDomains: curationConfig.preferredDomains,
    },
  };
}

// Parses the labeled, over-length ranked list (Task 33 §4). Defensive like
// the old parseRankedIds: fence-stripped, shape-validated, invalid/duplicate
// ids dropped, an unrecognized topic falls back to "other" rather than
// rejecting the whole item. `null` (not an empty array) signals "treat this
// like a parse failure" — same retry-then-fallback contract as before.
export function parseRankedItems(
  raw: string,
  validIds: ReadonlySet<string>,
  topicVocabulary: readonly string[],
  maxItems: number,
): RankedItem[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonFences(raw));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;

  const vocab = new Set(topicVocabulary.length > 0 ? topicVocabulary : ["other"]);
  const seen = new Set<string>();
  const items: RankedItem[] = [];
  for (const entry of parsed) {
    if (items.length >= maxItems) break;
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const id = rec.i;
    if (typeof id !== "string" || !validIds.has(id) || seen.has(id)) continue;
    seen.add(id);
    const rawTopic = typeof rec.topic === "string" ? rec.topic : "other";
    items.push({ id, topic: vocab.has(rawTopic) ? rawTopic : "other" });
  }
  return items.length > 0 ? items : null;
}

// Post-parse enforcement of the "at most MAX_PICKS_PER_SOURCE per source"
// hard rule — never trust the model to have actually counted. Walks the
// model's own ranked order, dropping any pick that would push its source
// over the cap; each drop reopens exactly one slot, backfilled from the rest
// of the pool in its existing order (newest-first — see agent-pool.ts),
// skipping ids the model already picked and still respecting the same cap.
// Only backfills to cover slots lost to cap violations — a model response
// that's simply shorter than pickCount (no violation, just fewer good items
// that day) is trusted as-is, same as before this rule existed. If the pool
// doesn't have enough other-source candidates to fill every reopened slot
// (an exhausted pool), returns fewer than pickCount rather than violating
// the cap to force a full count.
//
// Only used on the FALLBACK path now (see rankCandidates) — a successful
// labeled parse goes through selectPicks() below instead, which applies the
// same cap inline while also handling priority sources and topic quotas.
export function enforceRankingDiversity(
  rankedIds: string[],
  pool: Candidate[],
  pickCount: number,
): string[] {
  const byId = new Map(pool.map((c) => [c.id, c]));
  const perSourceCount = new Map<string, number>();
  const picks: string[] = [];
  const pickedIds = new Set<string>();
  let droppedForCap = 0;

  for (const id of rankedIds) {
    if (picks.length >= pickCount) break;
    const candidate = byId.get(id);
    if (!candidate) continue;
    const count = perSourceCount.get(candidate.sourceId) ?? 0;
    if (count >= MAX_PICKS_PER_SOURCE) {
      droppedForCap += 1;
      continue;
    }
    perSourceCount.set(candidate.sourceId, count + 1);
    picks.push(id);
    pickedIds.add(id);
  }

  if (droppedForCap > 0) {
    const backfillTarget = Math.min(pickCount, picks.length + droppedForCap);
    for (const candidate of pool) {
      if (picks.length >= backfillTarget) break;
      if (pickedIds.has(candidate.id)) continue;
      const count = perSourceCount.get(candidate.sourceId) ?? 0;
      if (count >= MAX_PICKS_PER_SOURCE) continue;
      perSourceCount.set(candidate.sourceId, count + 1);
      picks.push(candidate.id);
      pickedIds.add(candidate.id);
    }
    console.log(JSON.stringify({
      event: "rank_diversity_fixup",
      dropped: droppedForCap,
      picks: picks.length,
      pick_count: pickCount,
    }));
  }

  return picks;
}

// Post-parse enforcement of hard rule (d) — never trust the model to have
// actually caught a same-story duplicate. Walks the (already
// diversity-enforced) pick order; a candidate whose title is similar
// (>= STORY_SIMILARITY_THRESHOLD) to anything already kept — including a
// title from `recentTitles` (articles saved in the last 48h, see
// findRecentTitles) — is dropped as the lower-ranked duplicate, since
// whatever's already kept was ranked/considered first. Each drop reopens one
// slot, backfilled from the rest of the pool (newest-first), respecting both
// MAX_PICKS_PER_SOURCE and the same similarity check against everything kept
// so far (including backfilled picks) — mirrors enforceRankingDiversity's
// backfill shape above, just checking story similarity instead of a
// per-source count.
//
// Only used on the FALLBACK path now — see the comment on
// enforceRankingDiversity above.
export function dedupStories(
  pickedIds: string[],
  pool: Candidate[],
  pickCount: number,
  recentTitles: string[] = [],
): string[] {
  const byId = new Map(pool.map((c) => [c.id, c]));
  const kept: string[] = [];
  const keptTitles: string[] = [...recentTitles];
  const perSourceCount = new Map<string, number>();
  const consideredIds = new Set<string>();
  let droppedForStory = 0;

  const isDuplicateOfKept = (title: string): boolean =>
    keptTitles.some((t) => titleSimilarity(t, title) >= STORY_SIMILARITY_THRESHOLD);

  for (const id of pickedIds) {
    consideredIds.add(id);
    const candidate = byId.get(id);
    if (!candidate) continue;
    if (isDuplicateOfKept(candidate.title)) {
      droppedForStory += 1;
      continue;
    }
    kept.push(id);
    keptTitles.push(candidate.title);
    perSourceCount.set(candidate.sourceId, (perSourceCount.get(candidate.sourceId) ?? 0) + 1);
  }

  if (droppedForStory > 0) {
    const backfillTarget = Math.min(pickCount, kept.length + droppedForStory);
    for (const candidate of pool) {
      if (kept.length >= backfillTarget) break;
      if (consideredIds.has(candidate.id)) continue;
      const count = perSourceCount.get(candidate.sourceId) ?? 0;
      if (count >= MAX_PICKS_PER_SOURCE) continue;
      if (isDuplicateOfKept(candidate.title)) continue;
      kept.push(candidate.id);
      keptTitles.push(candidate.title);
      perSourceCount.set(candidate.sourceId, count + 1);
      consideredIds.add(candidate.id);
    }
    console.log(JSON.stringify({
      event: "rank_story_dedup",
      kept: kept.length,
      dropped: droppedForStory,
    }));
  }

  return kept;
}

// Used when the LLM call fails outright, or never returns a parseable,
// valid labeled list: newest-first, one per source, up to pickCount — then
// backfills from the remaining newest candidates if there weren't enough
// distinct sources to fill every slot. This naturally covers at least
// min(3, distinct source count) sources whenever pickCount >= 3, since the
// first pass visits every distinct source before any backfill happens.
// `candidates` is assumed already sorted newest-first (see agent-pool.ts).
//
// Task 33: the fallback path deliberately SKIPS topic quotas/priority
// sources entirely (see rankCandidates) — with no labeled data to work
// from, forcing quotas here would mean guessing topics, which is worse than
// just falling back to the pre-Task-33 behavior for this one run.
export function fallbackPicks(
  candidates: Candidate[],
  pickCount: number = DEFAULT_AGENT_DAILY_PICKS,
): string[] {
  const seenSources = new Set<string>();
  const picks: string[] = [];

  for (const c of candidates) {
    if (picks.length >= pickCount) break;
    if (seenSources.has(c.sourceId)) continue;
    seenSources.add(c.sourceId);
    picks.push(c.id);
  }
  if (picks.length < pickCount) {
    const pickedIds = new Set(picks);
    for (const c of candidates) {
      if (picks.length >= pickCount) break;
      if (pickedIds.has(c.id)) continue;
      picks.push(c.id);
    }
  }
  return picks;
}

export interface CurationSelectionConfig {
  topicQuotas: Record<string, number>;
  prioritySources: string[];
  preferredDomains: string[];
}

export interface SelectionComposition {
  picks: string[];
  byTopic: Record<string, number>;
  bySource: Record<string, number>;
  quotaFilled: Record<string, number>;
  priorityFilled: Record<string, boolean>;
}

// Task 33 §6: deterministic selection from the labeled ranked list — never
// trust the model to have actually applied variety rules, same philosophy
// as enforceRankingDiversity/dedupStories above, just restructured around
// three ordered passes instead of two:
//
//   1. PRIORITY SOURCES — each configured source id gets AT MOST one
//      guaranteed slot, taken from its highest-ranked (= first-listed)
//      candidate, but ONLY if that source appears in the ranked list at all
//      (the model already deemed it good enough to include) — this never
//      forces in a source the model rejected outright.
//   2. TOPIC QUOTAS — for each configured quota, fill best-first from
//      candidates labeled with that topic, skipping anything already
//      selected. Fewer matching candidates than the quota wants is fine
//      (unfillable quotas degrade silently, per curation.json's own docs);
//      the topic's own ranked order naturally backfills from more of the
//      same topic before falling through to general fill for any remainder.
//   3. GENERAL FILL — whatever's left of the ranked list, in order, with a
//      bounded preferred-domain tie-break (see below).
//
// Backfill preserves the first selection. The usual source cap applies to
// additional candidates first, then each round allows one more approved
// story per source. The same story check applies in every round.
export function selectPicks(
  rankedItems: RankedItem[],
  pool: Candidate[],
  config: CurationSelectionConfig,
  pickCount: number,
  recentTitles: string[] = [],
  options: { supplemental?: RankedItem[]; log?: boolean } = {},
): SelectionComposition {
  const byId = new Map(pool.map((c) => [c.id, c]));
  const topicById = new Map(
    [...rankedItems, ...(options.supplemental ?? [])].map((item) => [item.id, item.topic]),
  );

  const perSourceCount = new Map<string, number>();
  const keptTitles: string[] = [...recentTitles];
  const picked = new Set<string>();
  const picks: string[] = [];

  const isDuplicateOfKept = (title: string): boolean =>
    keptTitles.some((t) => titleSimilarity(t, title) >= STORY_SIMILARITY_THRESHOLD);

  function tryAdd(id: string, sourceLimit = MAX_PICKS_PER_SOURCE): boolean {
    if (picks.length >= pickCount || picked.has(id)) return false;
    const candidate = byId.get(id);
    if (!candidate) return false;
    const count = perSourceCount.get(candidate.sourceId) ?? 0;
    if (count >= sourceLimit) return false;
    if (isDuplicateOfKept(candidate.title)) return false;

    perSourceCount.set(candidate.sourceId, count + 1);
    keptTitles.push(candidate.title);
    picked.add(id);
    picks.push(id);
    return true;
  }

  const priorityFilled: Record<string, boolean> = {};
  const quotaFilled: Record<string, number> = {};
  const isPreferred = (item: RankedItem): boolean => {
    const candidate = byId.get(item.id);
    if (!candidate) return false;
    const host = hostname(candidate.url);
    return host !== null && domainMatchesAny(host, config.preferredDomains);
  };

  function fill(items: RankedItem[]) {
    for (const sourceId of config.prioritySources) {
      if (priorityFilled[sourceId]) continue;
      const candidate = items.find((item) => byId.get(item.id)?.sourceId === sourceId);
      priorityFilled[sourceId] = candidate ? tryAdd(candidate.id) : false;
    }
    for (const [topic, wanted] of Object.entries(config.topicQuotas)) {
      let got = quotaFilled[topic] ?? 0;
      for (const item of items) {
        if (got >= wanted) break;
        if (item.topic === topic && tryAdd(item.id)) got++;
      }
      quotaFilled[topic] = got;
    }

    // A preferred domain can advance by only one adjacent position.
    const remaining = items.filter((item) => !picked.has(item.id));
    for (let i = 0; i < remaining.length - 1; i++) {
      const item = remaining[i];
      if (isPreferred(item) || !isPreferred(remaining[i + 1])) continue;
      remaining[i] = remaining[i + 1];
      remaining[i + 1] = item;
    }
    for (const item of remaining) {
      if (picks.length >= pickCount) break;
      tryAdd(item.id);
    }
  }

  fill(rankedItems);
  if (options.supplemental) {
    fill(options.supplemental);
    const approved = [...rankedItems, ...options.supplemental];
    for (let cap = MAX_PICKS_PER_SOURCE + 1; picks.length < pickCount && cap <= pickCount; cap++) {
      const before = picks.length;
      for (const item of approved) {
        if (picks.length >= pickCount) break;
        tryAdd(item.id, cap);
      }
      if (picks.length === before) break;
    }
  }

  const finalPicks = picks.slice(0, pickCount);
  const byTopic: Record<string, number> = {};
  const bySource: Record<string, number> = {};
  for (const id of finalPicks) {
    const candidate = byId.get(id);
    if (!candidate) continue;
    const topic = topicById.get(id) ?? "other";
    byTopic[topic] = (byTopic[topic] ?? 0) + 1;
    bySource[candidate.sourceId] = (bySource[candidate.sourceId] ?? 0) + 1;
  }

  const composition: SelectionComposition = {
    picks: finalPicks,
    byTopic,
    bySource,
    quotaFilled,
    priorityFilled,
  };
  if (options.log !== false) logRankingSelection(composition, config);
  return composition;
}

function logRankingSelection(composition: SelectionComposition, config: CurationSelectionConfig) {
  for (const [sourceId, filled] of Object.entries(composition.priorityFilled)) {
    if (!filled) console.log(JSON.stringify({ event: "rank_priority_unfilled", sourceId }));
  }
  for (const [topic, wanted] of Object.entries(config.topicQuotas)) {
    const got = composition.quotaFilled[topic];
    if (got < wanted) {
      console.log(JSON.stringify({ event: "rank_quota_unfilled", topic, wanted, got }));
    }
  }
  console.log(JSON.stringify({ event: "rank_selection", ...composition }));
}

// selectPicks puts priority sources and topic quotas first. Restores the
// ranker's own order, best first: picks are saved in this order, so the
// earliest article of a run is its most relevant one. The Telegram drip and
// the site's pick of the day (pickOfTheDay.ts) both rely on that.
function inRankOrder(picks: readonly string[], ranked: readonly RankedItem[]): string[] {
  const position = new Map(ranked.map(({ id }, index) => [id, index]));
  return picks.toSorted((a, b) => position.get(a)! - position.get(b)!);
}

// When a valid ranking underfills the feed, ask once about the remaining
// candidates. A failed backfill can still use the original approved list.
// The recency fallback is reserved for failure of both primary attempts.
export async function rankCandidates(
  env: Env,
  interests: string,
  candidates: Candidate[],
  sources: readonly SourceConfig[] = [],
  now: Date = new Date(),
): Promise<string[]> {
  if (candidates.length === 0) return [];

  const pickCount = parseAgentDailyPicks(env.AGENT_DAILY_PICKS);
  const recentTitles = await loadRankingRecentTitles(env.DB, now);
  const configuredModel = env.RANK_MODEL?.trim() || env.SUMMARY_MODEL;
  const useClefFlash = configuredModel?.trim() === CLEF_FLASH_RANKER_MODEL;
  const model = resolveChatModel(configuredModel);
  const prompts = buildRankPrompts(interests, candidates, sources, pickCount);
  async function requestClefRanking(
    pool: Candidate[],
    maxItems: number,
    selectedTitles: readonly string[] = [],
  ): Promise<RankedItem[] | null> {
    const vocabulary = prompts.topicVocabulary.length > 0 ? prompts.topicVocabulary : ["other"];
    const rows: ClefRankDecision[] = [];
    for (let offset = 0; offset < pool.length; offset += CLEF_RANK_BATCH_SIZE) {
      const batch = pool.slice(offset, offset + CLEF_RANK_BATCH_SIZE);
      const payload = buildClefRankPayload(interests, batch, vocabulary, selectedTitles);
      try {
        const result = await withTimeout(
          env.AI.run(CLEF_FLASH_RANKER_MODEL, {
            model: CLEF_FLASH_REQUEST_MODEL,
            state: payload.state,
            questions: payload.questions,
          }),
          SUMMARIZE_CALL_TIMEOUT_MS,
          "ranking timed out",
        );
        const parsed = parseClefRankPayload(result, payload.keys, vocabulary);
        if (!parsed) return null;
        rows.push(...parsed.map((row) => ({ ...row, index: offset + row.index })));
      } catch {
        return null;
      }
    }
    rows.sort((a, b) => b.score - a.score || a.index - b.index);
    const ranked = rows.slice(0, maxItems).map(({ id, topic }) => ({ id, topic }));
    return ranked.length > 0 ? ranked : null;
  }
  async function requestRanking(
    prompt: Pick<RankPrompts, "system" | "user" | "maxItems">,
    pool: Candidate[],
    maxTokens: number,
    metadata: Record<string, string | number>,
    selectedTitles: readonly string[] = [],
  ): Promise<RankedItem[] | null> {
    if (useClefFlash) return requestClefRanking(pool, prompt.maxItems, selectedTitles);
    try {
      const response = await withTimeout(
        requestGatewayText(env, "ranking", model, prompt.system, prompt.user, maxTokens, metadata),
        SUMMARIZE_CALL_TIMEOUT_MS,
        "ranking timed out",
      );
      if (!response.usable || response.truncated) return null;
      return parseRankedItems(
        response.text,
        new Set(pool.map(({ id }) => id)),
        prompts.topicVocabulary,
        prompt.maxItems,
      );
    } catch {
      return null;
    }
  }

  for (let attempt = 1; attempt <= 2; attempt++) {
    const ranked = await requestRanking(prompts, candidates, RANK_MAX_TOKENS, { attempt });
    if (!ranked) continue;

    const config = prompts.selectionConfig;
    const first = selectPicks(ranked, candidates, config, pickCount, recentTitles, { log: false });
    const missing = pickCount - first.picks.length;
    if (missing === 0) {
      logRankingSelection(first, config);
      return inRankOrder(first.picks, ranked);
    }

    const pickedIds = new Set(first.picks);
    const rankedIds = new Set(ranked.map(({ id }) => id));
    const selectedTitles = candidates.filter(({ id }) => pickedIds.has(id)).map(({ title }) =>
      title
    );
    const keptTitles = recentTitles.concat(selectedTitles);
    const remaining = candidates.filter(({ id, title }) =>
      !rankedIds.has(id) &&
      !keptTitles.some((kept) => titleSimilarity(kept, title) >= STORY_SIMILARITY_THRESHOLD)
    );
    const maxItems = maxRankedItems(missing);
    const supplemental = remaining.length > 0
      ? await requestRanking(
        {
          system: buildRankSystemPrompt(missing, maxItems, prompts.topicVocabulary, true),
          user: `Already selected story titles: ${JSON.stringify(selectedTitles)}\n\n` +
            buildRankUserMessage(interests, remaining),
          maxItems,
        },
        remaining,
        RANK_BACKFILL_MAX_TOKENS,
        { attempt: 1, phase: "backfill" },
        selectedTitles,
      )
      : null;
    const final = selectPicks(ranked, candidates, config, pickCount, recentTitles, {
      supplemental: supplemental ?? [],
    });
    console.log(JSON.stringify({
      event: "rank_backfill",
      target: pickCount,
      initial_picks: first.picks.length,
      primary_ranked: ranked.length,
      remaining_candidates: remaining.length,
      supplemental_ranked: supplemental?.length ?? 0,
      final_picks: final.picks.length,
    }));
    return inRankOrder(final.picks, [...ranked, ...(supplemental ?? [])]);
  }

  return dedupStories(fallbackPicks(candidates, pickCount), candidates, pickCount, recentTitles);
}
