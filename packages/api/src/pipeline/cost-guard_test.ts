import "../env.d.ts";
import { assertEquals } from "@std/assert";
import { FakeD1 } from "../testing/fake_d1.ts";
import { createSummaryBudget, readSummaryBudgetUsage } from "./cost-guard.ts";

const now = new Date("2026-01-01T23:59:59Z");
const tomorrow = new Date("2026-01-02T00:00:00Z");

function env(limit: number, legacy = 0) {
  return {
    DB: new FakeD1(),
    CACHE: {
      get: (key: string) => Promise.resolve(key === "llm_calls:2026-01-01" ? String(legacy) : null),
    } as KVNamespace,
    DAILY_SUMMARY_LIMIT: limit,
  };
}

Deno.test("summary budget seeds from the old counter and competing reservations share the limit", async () => {
  const settings = env(4, 1);
  const first = createSummaryBudget(settings, now);
  const second = createSummaryBudget(settings, now);
  assertEquals(await readSummaryBudgetUsage(settings, now), { used: 1, limit: 4 });
  assertEquals((await Promise.all([first.reserve(2), second.reserve(2)])).sort(), [false, true]);
  assertEquals(await second.reserve(1), true);
  assertEquals(await first.reserve(1), false);
  assertEquals(await readSummaryBudgetUsage(settings, now), { used: 4, limit: 4 });
});

Deno.test("unused reservations are returned to the day they were reserved", async () => {
  const settings = env(3);
  const first = createSummaryBudget(settings, now);
  const second = createSummaryBudget(settings, tomorrow);
  assertEquals(await first.reserve(2), true);
  assertEquals(await second.reserve(1), true);
  await first.release(1);
  assertEquals(await readSummaryBudgetUsage(settings, now), { used: 1, limit: 3 });
  assertEquals(await first.reserve(2), true);
  assertEquals(await readSummaryBudgetUsage(settings, tomorrow), { used: 1, limit: 3 });
});
