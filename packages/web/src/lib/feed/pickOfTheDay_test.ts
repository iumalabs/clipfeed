import { assertEquals } from "@std/assert";
import { findPickOfTheDay, type PickCandidate } from "./pickOfTheDay.ts";

const NOW = new Date("2026-07-19T15:00:00.000Z");

function article(id: string, overrides: Partial<PickCandidate> = {}): PickCandidate {
  return {
    id,
    added_via: "agent",
    added_at: "2026-07-19T09:00:00.000Z",
    status: "ready",
    tags: ["lwn"],
    ...overrides,
  };
}

function pickId(...articles: PickCandidate[]): string | null {
  return findPickOfTheDay(articles, NOW)?.id ?? null;
}

Deno.test("findPickOfTheDay: the earliest ranked article of the day, whatever the list order", () => {
  const top = article("top", { added_at: "2026-07-19T05:00:01.000Z" });
  const second = article("second", { added_at: "2026-07-19T05:00:02.000Z" });
  const evening = article("evening", { added_at: "2026-07-19T17:00:01.000Z" });
  assertEquals(pickId(evening, second, top), "top");
  assertEquals(pickId(top, second, evening), "top");
});

Deno.test("findPickOfTheDay: ignores articles that were not ranked today or can't be read", () => {
  const early = "2026-07-19T01:00:00.000Z";
  assertEquals(
    pickId(
      article("manual", { added_via: "manual", added_at: early }),
      article("hn", { tags: ["hn", "ai"], added_at: early }),
      article("security", { tags: ["thehackernews", "security-alert"], added_at: early }),
      article("failed", { status: "failed", added_at: early }),
      article("yesterday", { added_at: "2026-07-18T23:59:00.000Z" }),
      article("pick"),
    ),
    "pick",
  );
});

Deno.test("findPickOfTheDay: null when nothing qualifies", () => {
  assertEquals(pickId(), null);
  assertEquals(pickId(article("manual", { added_via: "manual" })), null);
});
