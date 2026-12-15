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
import { findArticleIdByUrl, insertPendingArticle } from "../articles/db.ts";
import { enqueueArticleJob } from "../pipeline/queue.ts";
import { sourceFromUrl } from "../articles/validation.ts";
import { type AgentRunTrigger, recordAgentRun } from "./agent-run-tracker.ts";
import { normalizePublishedAt } from "../pipeline/publishedDate.ts";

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
): Promise<void> {
  try {
    await recordAgentRun(env.CACHE, { startedAt, picks, trigger });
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
  logAgentStage("sources", {
    duration_ms: Math.round(performance.now() - sourcesStart),
    fetched,
    failed: failed.map((f) => f.id),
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
    await recordRunCompletion(env, startedAt, 0, trigger);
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
    // Idempotency backstop: buildCandidatePool already excludes URLs that
    // exist in D1 as of the pool query, but re-check right before insert in
    // case of same-run duplicates (two picks canonicalizing to one URL
    // slipping past dedupe) — cheap, and guarantees no double-insert.
    const existingId = await findArticleIdByUrl(env.DB, pick.url);
    if (existingId) continue;

    const id = crypto.randomUUID();
    // Task 62: an RSS candidate's own publishedAt — for Hacker News
    // specifically this is when the story was POSTED TO HN, not when the
    // linked article itself was published, so it's a fallback baseline
    // only. The pipeline's own extraction stage (extract.ts) gets a second,
    // more authoritative look at the actual page's metadata once this
    // article is processed, and overwrites this value when it finds one
    // (see PipelineSuccessUpdate.publishedAt / markArticleReady).
    await insertPendingArticle(env.DB, {
      id,
      url: pick.url,
      title: pick.title,
      source: sourceFromUrl(pick.url),
      tags: [pick.sourceId],
      added_via: "agent",
      added_at: new Date().toISOString(),
      published_at: normalizePublishedAt(pick.publishedAt) ?? undefined,
    });

    // Sequential, not parallel — stays well inside CPU limits. The
    // pipeline's own daily-budget check handles exhaustion mid-run: once
    // the budget runs out, remaining picks land as 'failed: daily-limit',
    // same as any other over-budget save (see pipeline.ts). No ExecutionContext
    // is threaded through here — this whole job already runs inside a
    // waitUntil()'d task at every call site (cron, manual trigger, /scrape),
    // so when JOBS isn't configured, enqueueArticleJob's fallback just awaits
    // the pipeline inline, same as it always has; when JOBS *is* configured
    // (the intended path), each pick is a fast enqueue and this loop finishes
    // quickly, matching the "fetch+rank only" goal for this job's own runtime.
    await enqueueArticleJob(env, undefined, { kind: "process", articleId: id });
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
  await recordRunCompletion(env, startedAt, picksRun, trigger);
}
