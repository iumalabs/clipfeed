import "../env.d.ts";

type BudgetEnv = Pick<Env, "DB" | "CACHE" | "DAILY_SUMMARY_LIMIT">;

export interface SummaryBudget {
  reserve(calls: number): Promise<boolean>;
  release(calls: number): Promise<void>;
}

export class SummaryBudgetExhausted extends Error {
  constructor() {
    super("daily-limit");
  }
}

async function legacyUsage(cache: KVNamespace, day: string): Promise<number> {
  const count = Number(await cache.get(`llm_calls:${day}`));
  return Number.isSafeInteger(count) && count > 0 ? count : 0;
}

// Every generation uses one UTC day for its reservations and refunds, even if
// it finishes after midnight. Seed a new row with any usage from the old KV
// counter so changing deployments mid-day does not grant a new allowance.
export function createSummaryBudget(env: BudgetEnv, now = new Date()): SummaryBudget {
  const day = now.toISOString().slice(0, 10);
  let baseline: Promise<number> | undefined;
  return {
    async reserve(calls) {
      baseline ??= legacyUsage(env.CACHE, day);
      const seed = await baseline;
      const limit = Number(env.DAILY_SUMMARY_LIMIT);
      const reserved = await env.DB.prepare(
        `INSERT INTO daily_summary_budget (day, used)
         SELECT ?1, ?2 + ?3 WHERE ?2 + ?3 <= ?4
         ON CONFLICT (day) DO UPDATE SET used = daily_summary_budget.used + ?3
         WHERE daily_summary_budget.used + ?3 <= ?4
         RETURNING used`,
      ).bind(day, seed, calls, limit).first();
      return reserved !== null;
    },
    async release(calls) {
      await env.DB.prepare("UPDATE daily_summary_budget SET used = used - ? WHERE day = ?")
        .bind(calls, day).run();
    },
  };
}

export async function readSummaryBudgetUsage(
  env: BudgetEnv,
  now = new Date(),
): Promise<{ used: number; limit: number }> {
  const day = now.toISOString().slice(0, 10);
  const count = await env.DB.prepare("SELECT used FROM daily_summary_budget WHERE day = ?")
    .bind(day).first<{ used: number }>();
  return { used: count?.used ?? await legacyUsage(env.CACHE, day), limit: env.DAILY_SUMMARY_LIMIT };
}
