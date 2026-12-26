import "../env.d.ts";
import type { Candidate, SourceConfig } from "./agent-types.ts";
import { fetchAllCandidates, SOURCES } from "./sources.ts";
import { buildConfiguredCandidatePool } from "./agent-pool.ts";
import {
  HACKER_NEWS_SOURCE_ID,
  parseAgentHnDailyPicks,
  rankCandidates,
  selectHackerNewsPicks,
} from "./ranking.ts";
import { savePickedCandidate } from "./save-pick.ts";
import { type AgentRunTrigger, recordAgentRun } from "./agent-run-tracker.ts";

// Structured, category-level stage log for the agent job — counts and ids
// only, never candidate titles/snippets or credentials.
function logAgentStage(stage: string, extra: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ event: "agent_stage", stage, ...extra }));
}

// Task 36 Part B: records this run's completion for the day's idempotency
// marker (see agent-run-tracker.ts) — best-effort, wrapped so a KV failure
// here can't turn runAgentJob's documented "never throws" into a lie. A
// missed marker write just means the next scheduled/manual trigger won't
// see this run in its history, which degrades back to today's existing
// (imperfect) behavior rather than crashing anything.
async function recordRunCompletion(
  env: Env,
  startedAt: string,
  picks: number,
  trigger: AgentRunTrigger,
  failedSources: string[],
): Promise<void> {
  try {
    await recordAgentRun(env.CACHE, { startedAt, picks, trigger, failedSources });
  } catch (err) {
    console.warn(JSON.stringify({ event: "agent_run_record_failed", error: String(err) }));
  }
}

// Runs the daily scraping agent end to end: fetch trusted sources -> build
// a deduped 24h candidate pool -> rank against the owner's interests ->
// save + summarize the top picks, one at a time. Called from
// ctx.executionCtx.waitUntil() (the scheduled hour-dispatch, the manual
// POST /api/admin/agent/run endpoint, or the Telegram /scrape command) —
// never throws; a failure at any stage before execution just means zero
// picks this run, not a crashed waitUntil task.
export async function runAgentJob(
  env: Env,
  sources: SourceConfig[] = SOURCES,
  trigger: AgentRunTrigger = "manual",
): Promise<void> {
  const runStart = performance.now();
  const startedAt = new Date().toISOString();

  const sourcesStart = performance.now();
  const { candidates, fetched, failed } = await fetchAllCandidates(sources);
  const failedSources = failed.map((f) => f.id);
  logAgentStage("sources", {
    duration_ms: Math.round(performance.now() - sourcesStart),
    fetched,
    failed: failedSources,
  });

  const poolStart = performance.now();
  const { pool, dedupDrops, blockedDropped, robotsDropped } = await buildConfiguredCandidatePool(
    env,
    candidates,
  );
  const dedupDropCounts = { url: 0, title: 0, jaccard: 0, semantic: 0 };
  for (const drop of dedupDrops) dedupDropCounts[drop.reason] += 1;
  logAgentStage("pool", {
    duration_ms: Math.round(performance.now() - poolStart),
    pool_size: pool.length,
    dedup_dropped: dedupDrops.length,
    dedup_dropped_by_reason: dedupDropCounts,
    blocked_dropped: blockedDropped,
    robots_dropped: robotsDropped,
  });

  if (pool.length === 0) {
    logAgentStage("done", { duration_ms: Math.round(performance.now() - runStart), picks_run: 0 });
    await recordRunCompletion(env, startedAt, 0, trigger, failedSources);
    return;
  }

  const rankStart = performance.now();
  // Hacker News has its own feed and its own AGENT_HN_DAILY_PICKS quota, so
  // it is selected separately instead of competing for the main feed's
  // AGENT_DAILY_PICKS slots. Main ranking still only sees non-HN candidates,
  // keeping each feed's limit accounting independent.
  const mainPool = pool.filter((c) => c.sourceId !== HACKER_NEWS_SOURCE_ID);
  const hnPool = pool.filter((c) => c.sourceId === HACKER_NEWS_SOURCE_ID);
  const pickedIds = mainPool.length > 0
    ? await rankCandidates(env, env.INTEREST_TOPICS, mainPool, sources)
    : [];
  const poolById = new Map(mainPool.map((c) => [c.id, c]));
  const orderedMainPicks = pickedIds
    .map((id) => poolById.get(id))
    .filter((c): c is Candidate => c !== undefined);
  const hnLimit = parseAgentHnDailyPicks(env.AGENT_HN_DAILY_PICKS);
  const hnPickIds = selectHackerNewsPicks(
    hnPool,
    hnLimit,
    orderedMainPicks.map((c) => c.title),
  );
  const hnById = new Map(hnPool.map((c) => [c.id, c]));
  const orderedHnPicks = hnPickIds
    .map((id) => hnById.get(id))
    .filter((c): c is Candidate => c !== undefined);
  logAgentStage("rank", {
    duration_ms: Math.round(performance.now() - rankStart),
    picks: orderedMainPicks.map((c) => ({ id: c.id, source: c.sourceId })),
    hn_picks: orderedHnPicks.map((c) => ({ id: c.id, source: c.sourceId })),
    hn_limit: hnLimit,
  });

  const orderedPicks = [
    ...orderedMainPicks.map((candidate) => ({ candidate, feed: "main" as const })),
    ...orderedHnPicks.map((candidate) => ({ candidate, feed: "hn" as const })),
  ];
  let picksRun = 0;
  let mainPicksRun = 0;
  let hnPicksRun = 0;
  for (const { candidate: pick, feed } of orderedPicks) {
    // Sequential, not parallel — stays well inside CPU limits.
    if (!await savePickedCandidate(env, pick)) continue;
    picksRun += 1;
    if (feed === "hn") hnPicksRun += 1;
    else mainPicksRun += 1;
  }

  logAgentStage("done", {
    duration_ms: Math.round(performance.now() - runStart),
    picks_run: picksRun,
    main_picks_run: mainPicksRun,
    hn_picks_run: hnPicksRun,
  });
  await recordRunCompletion(env, startedAt, picksRun, trigger, failedSources);
}
