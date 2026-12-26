import "../env.d.ts";
import { assert, assertEquals } from "@std/assert";
import type { AgentRunRecord } from "../agent/agent-run-tracker.ts";
import { ownerAlertText } from "../telegram/telegram-strings.ts";
import { findProblems, isOwnerAlertHour, runOwnerAlertJob } from "./owner-alert.ts";

const NOW = new Date("2026-12-26T06:00:00Z");
const HOURS = [5, 17];

function run(startedAt: string, overrides: Partial<AgentRunRecord> = {}): AgentRunRecord {
  return { startedAt, picks: 20, trigger: "scheduled", failedSources: [], ...overrides };
}

const HEALTHY_RUNS = [
  run("2026-12-24T17:00:10Z"),
  run("2026-12-25T05:00:10Z"),
  run("2026-12-25T17:00:10Z"),
  run("2026-12-26T05:00:10Z"),
];

function makeEnv(
  { runs = HEALTHY_RUNS, errors = [], used = 80 }: {
    runs?: AgentRunRecord[];
    errors?: string[];
    used?: number;
  } = {},
): Env {
  const get = (key: string) => {
    const day = key.replace("agentrun:", "");
    const history = runs.filter((r) => r.startedAt.startsWith(day));
    return Promise.resolve(history.length > 0 ? JSON.stringify(history) : null);
  };
  const prepare = (sql: string) => ({
    bind: (value: string) => ({
      // The budget is only ever used up on the day before the check.
      first: () => Promise.resolve({ used: value === "2026-12-25" ? used : 0 }),
      all: () => {
        assert(sql.includes("status = 'failed'"));
        assertEquals(value, "2026-12-25T06:00:00.000Z");
        return Promise.resolve({ results: errors.map((error) => ({ error })) });
      },
    }),
  });
  return {
    CACHE: { get },
    DB: { prepare },
    DAILY_SUMMARY_LIMIT: 120,
    TELEGRAM_BOT_TOKEN: "test-token",
    TELEGRAM_WEBHOOK_SECRET: "test-secret",
    TELEGRAM_OWNER_CHAT_ID: "42",
    TELEGRAM_CHANNEL_ID: "-100",
  } as unknown as Env;
}

async function sentMessages(env: Env, status = 200): Promise<Record<string, unknown>[]> {
  const originalFetch = globalThis.fetch;
  const sent: Record<string, unknown>[] = [];
  globalThis.fetch = ((_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return Promise.resolve(
      Response.json({ ok: status === 200, result: { message_id: 1 } }, { status }),
    );
  }) as typeof fetch;
  try {
    await runOwnerAlertJob(env, HOURS, NOW);
    return sent;
  } finally {
    globalThis.fetch = originalFetch;
  }
}

Deno.test("isOwnerAlertHour: one hour after the first run, also across midnight", () => {
  assertEquals(isOwnerAlertHour([5, 17], 6), true);
  assertEquals(isOwnerAlertHour([5, 17], 18), false);
  assertEquals(isOwnerAlertHour([23], 0), true);
  assertEquals(isOwnerAlertHour([], 6), false);
});

Deno.test("runOwnerAlertJob: sends nothing on a normal day", async () => {
  const env = makeEnv({ errors: Array(4).fill("internal: fetch: upstream responded 403") });
  assertEquals(await sentMessages(env), []);
});

Deno.test("runOwnerAlertJob: messages the owner's chat, not the channel", async () => {
  const [message, ...rest] = await sentMessages(makeEnv({ used: 120 }));
  assertEquals(rest, []);
  assertEquals(message.chat_id, "42");
  assert(String(message.text).includes("лимит пересказов (120)"));
});

Deno.test("runOwnerAlertJob: a Telegram error does not throw", async () => {
  assertEquals((await sentMessages(makeEnv({ used: 120 }), 500)).length > 0, true);
});

Deno.test("findProblems: a scheduled run that did not complete", async () => {
  const runs = HEALTHY_RUNS.filter((r) => r.startedAt !== "2026-12-25T17:00:10Z");
  assertEquals(await findProblems(makeEnv({ runs }), HOURS, NOW), [
    { kind: "missed_run", hour: 17 },
  ]);
});

Deno.test("findProblems: runs that saved no articles", async () => {
  const runs = HEALTHY_RUNS.map((r) => ({ ...r, picks: 0 }));
  assertEquals(await findProblems(makeEnv({ runs }), HOURS, NOW), [{ kind: "no_articles" }]);
});

Deno.test("findProblems: only a source that failed in all of the last four runs", async () => {
  const runs = HEALTHY_RUNS.map((r, i) => ({
    ...r,
    failedSources: i === 2 ? ["lwn"] : ["lwn", "techspot"],
  }));
  assertEquals(await findProblems(makeEnv({ runs }), HOURS, NOW), [
    { kind: "broken_sources", sources: ["lwn"] },
  ]);
  assertEquals(await findProblems(makeEnv({ runs: runs.slice(1) }), HOURS, NOW), []);
});

Deno.test("findProblems: run records from before failedSources existed are fine", async () => {
  const runs = HEALTHY_RUNS.map(({ failedSources: _, ...r }) => r);
  assertEquals(await findProblems(makeEnv({ runs }), HOURS, NOW), []);
});

Deno.test("findProblems: groups the same error, whatever the text length in it", async () => {
  const errors = [0, 1, 12, 88, 184].map((n) => `extraction: insufficient text (${n} chars)`);
  assertEquals(await findProblems(makeEnv({ errors }), HOURS, NOW), [
    { kind: "repeated_error", error: "extraction: insufficient text", count: 5 },
  ]);
});

Deno.test("ownerAlertText: lists every problem", () => {
  const text = ownerAlertText([
    { kind: "missed_run", hour: 5 },
    { kind: "broken_sources", sources: ["lwn", "hn"] },
  ]);
  assertEquals(text.split("\n").slice(2), [
    "• Сбор новостей в 05:00 UTC не завершился.",
    "• Источники не загружаются около двух дней: lwn, hn.",
  ]);
});
