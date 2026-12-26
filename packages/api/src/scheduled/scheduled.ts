import "../env.d.ts";
import { runAgentJob } from "../agent/agent.ts";
import { hasRunAtHourToday } from "../agent/agent-run-tracker.ts";
import { runHealingJob } from "../pipeline/healing.ts";
import { runSecurityFeedJob } from "../agent/security-feed.ts";
import { isOwnerAlertHour, runOwnerAlertJob } from "./owner-alert.ts";
import { isSecurityStreamActive, runPublishJob } from "../telegram/telegram-publish.ts";

// [vars] string, not a number — an empty or invalid value disables the
// agent job entirely, same "safe default = off" pattern as the rest of
// this app's optional integrations (Access, Turnstile, Telegram).
export function parseHour(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n < 0 || n > 23) return null;
  return n;
}

// Cron trigger (wrangler.toml [triggers] crons = ["*/15 * * * *"]) fires
// every 15 minutes. The Telegram drip (telegram-publish.ts's runPublishJob)
// runs on EVERY tick, alternating between its two streams and gating itself
// via its own window + PUBLISH_ENABLED. It goes first so that a slow agent run
// can't delay a post past its slot.
//
// Everything else runs only on the :00 and :30 ticks: the security feed poll,
// the scraping agent and the healing sweep. The agent is gated by UTC hour
// (AGENT_HOUR_UTC and, optionally, a second run at AGENT_HOUR_UTC_2) and is
// idempotency-checked PER HOUR (see agent-run-tracker.ts's hasRunAtHourToday)
// so the twice-an-hour ticks don't double-run either slot, while still letting
// the two configured hours each fire once. The daily problem report to the owner
// (see owner-alert.ts) runs one hour after the first agent run. The security poll runs before the
// agent so that a fresh finding goes to the security stream instead of being
// picked for the general one.
export async function handleScheduled(
  env: Env,
  scheduledTimeMs: number,
  ctx?: ExecutionContext,
): Promise<void> {
  const now = new Date(scheduledTimeMs);
  const currentHour = now.getUTCHours();

  await runPublishJob(env, scheduledTimeMs);
  if (now.getUTCMinutes() % 30 >= 15) return;

  if (isSecurityStreamActive(env, scheduledTimeMs)) await runSecurityFeedJob(env, now);

  const agentHours = [parseHour(env.AGENT_HOUR_UTC), parseHour(env.AGENT_HOUR_UTC_2 ?? "")]
    .filter((hour): hour is number => hour !== null);

  if (now.getUTCMinutes() < 15 && isOwnerAlertHour(agentHours, currentHour)) {
    await runOwnerAlertJob(env, agentHours, now);
  }

  if (agentHours.includes(currentHour)) {
    // Run-level idempotency — if the agent already ran at THIS hour today
    // (a prior tick this same hour, or a manual trigger during this hour —
    // see agent-run-tracker.ts), skip rather than doubling this slot's
    // picks. A run recorded at the OTHER configured hour never blocks this
    // one. Manual triggers (POST /api/admin/agent/run, /scrape)
    // deliberately do NOT check this: owner intent always wins there, they
    // just get a warning first (see index.ts/telegram-webhook.ts).
    if (await hasRunAtHourToday(env.CACHE, currentHour, now)) {
      console.log(JSON.stringify({
        event: "agent_run_skipped",
        reason: "already_ran_this_hour",
        hour: currentHour,
      }));
    } else {
      await runAgentJob(env, undefined, "scheduled");
    }
  }
  await runHealingJob(env, ctx);
}
