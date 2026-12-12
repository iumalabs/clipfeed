import { assertEquals, assertRejects } from "@std/assert";
import { FEW_SHOT_EXAMPLE_SUMMARY } from "./summarize.ts";
import { summarizeCanaryArticle, summaryCanaryGateway } from "./summary-canary.ts";

const article = {
  title: "Fictional Co. raises the price of its storage plan",
  text: "Fictional Co. will raise its storage subscription from $5 to $8 a month on September 1.",
  targetBodyChars: 800,
};
const validText = JSON.stringify(FEW_SHOT_EXAMPLE_SUMMARY);
const lunaReply = {
  status: "completed",
  output: [{ type: "message", content: [{ type: "output_text", text: validText }] }],
};
const haikuReply = { stop_reason: "end_turn", content: [{ type: "text", text: validText }] };

Deno.test("summary canary selection requires a configured share and first agent queue delivery", () => {
  const now = new Date("2026-12-12T00:00:00Z");
  const settings = {
    SUMMARY_CANARY_PERCENT: "10",
    SUMMARY_CANARY_GATEWAY_ID: "test",
    SUMMARY_CANARY_UNTIL: "2026-12-19T00:00:00Z",
  };
  const articles = Array.from({ length: 100 }, (_, i) => ({
    id: String(i),
    addedVia: "agent",
    processingAttempt: 1,
  }));
  const enrolled = articles.find((item) => summaryCanaryGateway(settings, item, now) === "test")!;
  assertEquals(summaryCanaryGateway(settings, enrolled, now), "test");
  assertEquals(
    summaryCanaryGateway({ ...settings, SUMMARY_CANARY_PERCENT: "0" }, enrolled, now),
    null,
  );
  assertEquals(
    summaryCanaryGateway({ ...settings, SUMMARY_CANARY_PERCENT: "11" }, enrolled, now),
    null,
  );
  assertEquals(
    summaryCanaryGateway({ ...settings, SUMMARY_CANARY_GATEWAY_ID: "" }, enrolled, now),
    null,
  );
  assertEquals(
    summaryCanaryGateway({ ...settings, SUMMARY_CANARY_UNTIL: "" }, enrolled, now),
    null,
  );
  assertEquals(
    summaryCanaryGateway(settings, enrolled, new Date(settings.SUMMARY_CANARY_UNTIL)),
    null,
  );
  assertEquals(summaryCanaryGateway(settings, { ...enrolled, addedVia: "manual" }, now), null);
  assertEquals(summaryCanaryGateway(settings, { ...enrolled, processingAttempt: 2 }, now), null);
});

Deno.test("valid Luna output uses Responses and completes without calling the fallback", async () => {
  let reserved = 0;
  const calls: string[] = [];
  const summary = await summarizeCanaryArticle(
    {
      run(model, payload, options) {
        calls.push(model);
        assertEquals(options?.gateway.metadata?.trial, "clipfeed-summary-canary");
        assertEquals(options?.gateway.skipCache, true);
        assertEquals(options?.gateway.collectLog, false);
        assertEquals((payload as { store: boolean }).store, false);
        return Promise.resolve(lunaReply);
      },
    },
    "test",
    article,
    () => Promise.resolve(++reserved === 1),
  );
  assertEquals(summary?.summary.title_ru, FEW_SHOT_EXAMPLE_SUMMARY.title_ru);
  assertEquals(summary?.model, "openai/gpt-6-luna");
  assertEquals(calls, ["openai/gpt-6-luna"]);
});

Deno.test("Haiku still has its reserved call when Luna requires fallback at the daily limit", async () => {
  const calls: string[] = [];
  let reserved = 0;
  const summary = await summarizeCanaryArticle(
    {
      run(model, _payload, options) {
        calls.push(model);
        assertEquals(options?.gateway.metadata?.role, calls.length === 1 ? "primary" : "fallback");
        return Promise.resolve(
          calls.length === 1 ? { status: "completed", output: [] } : haikuReply,
        );
      },
    },
    "test",
    article,
    () => Promise.resolve(++reserved === 1),
  );
  assertEquals(summary?.summary.title_ru, FEW_SHOT_EXAMPLE_SUMMARY.title_ru);
  assertEquals(summary?.model, "anthropic/claude-haiku-5.5");
  assertEquals(reserved, 2);
  assertEquals(calls, ["openai/gpt-6-luna", "anthropic/claude-haiku-5.5"]);
});

Deno.test("canary makes no inference without an extra slot and masks provider failures", async () => {
  const calls: string[] = [];
  const ai: Ai = {
    run(model) {
      calls.push(model);
      return Promise.reject(new Error("Private upstream error"));
    },
  };
  assertEquals(
    await summarizeCanaryArticle(ai, "test", article, () => Promise.resolve(false)),
    null,
  );
  assertEquals(calls, []);
  await assertRejects(
    () => summarizeCanaryArticle(ai, "test", article, () => Promise.resolve(true)),
    Error,
    "Luna canary and Haiku fallback failed",
  );
  assertEquals(calls, ["openai/gpt-6-luna", "anthropic/claude-haiku-5.5"]);
});
