import "../env.d.ts";
import {
  type AgentRunRecord,
  hasRunAtHourToday,
  readAgentRunHistory,
} from "../agent/agent-run-tracker.ts";
import { readSummaryBudgetUsage } from "../pipeline/cost-guard.ts";
import { readTelegramConfig, sendMessage } from "../telegram/telegram-client.ts";
import { type OwnerAlertProblem, ownerAlertText } from "../telegram/telegram-strings.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

// A few articles fail on any normal day (paywalls, pages without text). Up to
// four a day share the same error; an outage affects a whole batch.
const SAME_ERROR_THRESHOLD = 5;

// Feeds have short outages. Four runs are about two days on the default
// schedule of two runs a day.
const SOURCE_FAILED_RUNS = 4;

// The check runs one hour after the day's first agent run, when that run's
// articles have been processed.
export function isOwnerAlertHour(agentHours: number[], currentHour: number): boolean {
  return agentHours.length > 0 && currentHour === (agentHours[0] + 1) % 24;
}

async function findMissedRuns(
  cache: KVNamespace,
  agentHours: number[],
  now: Date,
): Promise<number[]> {
  const missed: number[] = [];
  for (const hour of agentHours) {
    const slotIsToday = hour < now.getUTCHours();
    const slotDay = slotIsToday ? now : new Date(now.getTime() - DAY_MS);
    if (!await hasRunAtHourToday(cache, hour, slotDay)) missed.push(hour);
  }
  return missed;
}

// Oldest first. The history of each day is kept for 48 hours, so this covers
// today and the two days before.
async function readRecentRuns(cache: KVNamespace, now: Date): Promise<AgentRunRecord[]> {
  const days = [2, 1, 0].map((n) => new Date(now.getTime() - n * DAY_MS));
  return (await Promise.all(days.map((day) => readAgentRunHistory(cache, day)))).flat();
}

function findBrokenSources(runs: AgentRunRecord[]): string[] {
  const recent = runs.slice(-SOURCE_FAILED_RUNS);
  if (recent.length < SOURCE_FAILED_RUNS) return [];
  return (recent[0].failedSources ?? []).filter((id) =>
    recent.every((run) => run.failedSources?.includes(id))
  );
}

async function findRepeatedErrors(
  db: D1Database,
  since: Date,
): Promise<{ error: string; count: number }[]> {
  const { results } = await db.prepare(
    "SELECT error FROM articles WHERE status = 'failed' AND added_at >= ?",
  ).bind(since.toISOString()).all<{ error: string | null }>();
  const counts = new Map<string, number>();
  for (const row of results) {
    // "insufficient text (0 chars)" and "(120 chars)" are the same error.
    const error = (row.error ?? "unknown error").replace(/ \(\d+ chars\)/, "");
    counts.set(error, (counts.get(error) ?? 0) + 1);
  }
  return [...counts]
    .filter(([error, count]) => count >= SAME_ERROR_THRESHOLD && error !== "daily-limit")
    .map(([error, count]) => ({ error, count }));
}

export async function findProblems(
  env: Env,
  agentHours: number[],
  now: Date,
): Promise<OwnerAlertProblem[]> {
  const dayAgo = new Date(now.getTime() - DAY_MS);
  const [missedHours, runs, errors, budget] = await Promise.all([
    findMissedRuns(env.CACHE, agentHours, now),
    readRecentRuns(env.CACHE, now),
    findRepeatedErrors(env.DB, dayAgo),
    readSummaryBudgetUsage(env, dayAgo),
  ]);

  const problems: OwnerAlertProblem[] = missedHours.map((hour) => ({ kind: "missed_run", hour }));
  const lastDayRuns = runs.filter((run) => new Date(run.startedAt) >= dayAgo);
  if (lastDayRuns.length > 0 && lastDayRuns.every((run) => run.picks === 0)) {
    problems.push({ kind: "no_articles" });
  }
  const sources = findBrokenSources(runs);
  if (sources.length > 0) problems.push({ kind: "broken_sources", sources });
  for (const { error, count } of errors) problems.push({ kind: "repeated_error", error, count });
  if (budget.used >= Number(budget.limit)) {
    problems.push({ kind: "budget_used_up", limit: Number(budget.limit) });
  }
  return problems;
}

// Messages the owner's own chat, never the channel, and only when there is
// something to report. Never throws: a failed check must not stop the other
// scheduled jobs.
export async function runOwnerAlertJob(env: Env, agentHours: number[], now: Date): Promise<void> {
  try {
    const config = readTelegramConfig(env);
    if (!config) return;
    const problems = await findProblems(env, agentHours, now);
    console.log(JSON.stringify({ event: "owner_alert", problems: problems.map((p) => p.kind) }));
    if (problems.length === 0) return;
    await sendMessage(config.botToken, config.ownerChatId, ownerAlertText(problems));
  } catch (err) {
    console.error(JSON.stringify({
      event: "owner_alert_failed",
      error: err instanceof Error ? err.message : String(err),
    }));
  }
}
