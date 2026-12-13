import { assert, assertEquals, assertRejects } from "@std/assert";
import { DEFAULT_HAIKU_MODEL, HAIKU_FALLBACK_MODEL, LUNA_MODEL } from "./ai-gateway.ts";
import { SummaryBudgetExhausted } from "./cost-guard.ts";
import { FEW_SHOT_EXAMPLE_SUMMARY } from "./summarize.ts";
import { summarizeThroughGateway } from "./summary-canary.ts";

const article = {
  title: "Storage plan increases",
  text: "A storage provider raised its prices.",
  addedVia: "agent",
};
const validText = JSON.stringify(FEW_SHOT_EXAMPLE_SUMMARY);
const luna = {
  status: "completed",
  output: [{ type: "message", content: [{ type: "output_text", text: validText }] }],
};
const haiku = { content: [{ type: "text", text: validText }] };

function budget(limit: number) {
  let used = 0;
  return {
    get used() {
      return used;
    },
    reserve(calls: number) {
      if (used + calls > limit) return Promise.resolve(false);
      used += calls;
      return Promise.resolve(true);
    },
    release(calls: number) {
      used -= calls;
      return Promise.resolve();
    },
  };
}

Deno.test("agent summary runs Luna through the Gateway and refunds unused fallback", async () => {
  const available = budget(2);
  const calls: string[] = [];
  const result = await summarizeThroughGateway(
    {
      SUMMARY_MODEL: DEFAULT_HAIKU_MODEL,
      CF_AI_GATEWAY_ID: "testing-gateway",
      AI: {
        run(model, payload, options) {
          calls.push(model);
          assertEquals(options?.gateway.id, "testing-gateway");
          assertEquals(options?.gateway.collectLog, false);
          assertEquals(options?.gateway.metadata?.route, "summary");
          assertEquals((payload as { store: boolean }).store, false);
          return Promise.resolve(luna);
        },
      },
    },
    article,
    available,
  );
  assertEquals(calls, [LUNA_MODEL]);
  assertEquals(result.summary, FEW_SHOT_EXAMPLE_SUMMARY);
  assertEquals(available.used, 1);
});

Deno.test("agent summary uses only Haiku 5.5 with one slot and calls neither model at zero", async () => {
  const calls: string[] = [];
  const env = {
    SUMMARY_MODEL: DEFAULT_HAIKU_MODEL,
    AI: {
      run(model: string) {
        calls.push(model);
        return Promise.resolve(haiku);
      },
    },
  };
  const one = budget(1);
  assertEquals((await summarizeThroughGateway(env, article, one)).model, HAIKU_FALLBACK_MODEL);
  await assertRejects(
    () => summarizeThroughGateway(env, article, budget(0)),
    SummaryBudgetExhausted,
  );
  assertEquals(calls, [HAIKU_FALLBACK_MODEL]);
  assertEquals(one.used, 1);
});

for (const first of ["provider failure", "invalid response"] as const) {
  Deno.test(`agent summary falls back after ${first} without overspending`, async () => {
    const calls: string[] = [];
    const available = budget(3);
    const result = await summarizeThroughGateway(
      {
        SUMMARY_MODEL: DEFAULT_HAIKU_MODEL,
        AI: {
          run(model, payload, options) {
            calls.push(model);
            assertEquals(options?.gateway.metadata?.route, "summary-remediation");
            assert(JSON.stringify(payload).includes("unsupported claim"));
            if (model !== LUNA_MODEL) return Promise.resolve(haiku);
            if (first === "provider failure") {
              return Promise.reject(new Error("Private provider error"));
            }
            return Promise.resolve({ status: "completed", output: [] });
          },
        },
      },
      { ...article, priorViolations: "unsupported claim", priorViolationsKind: "faithfulness" },
      available,
    );
    const primary = first === "provider failure" ? [LUNA_MODEL] : [LUNA_MODEL, LUNA_MODEL];
    assertEquals(calls, [...primary, HAIKU_FALLBACK_MODEL]);
    assertEquals(available.used, calls.length);
    assertEquals(result.model, HAIKU_FALLBACK_MODEL);
  });
}

Deno.test("Luna timeout triggers reserved Haiku fallback without another Luna call", async () => {
  const original = globalThis.setTimeout;
  let firstTimer = true;
  globalThis.setTimeout = ((callback: () => void, delay?: number) => {
    const timeout = firstTimer ? 0 : delay;
    firstTimer = false;
    return original(callback, timeout);
  }) as typeof setTimeout;
  try {
    const calls: string[] = [];
    const available = budget(2);
    const result = await summarizeThroughGateway(
      {
        AI: {
          run(model) {
            calls.push(model);
            return model === LUNA_MODEL ? new Promise(() => {}) : Promise.resolve(haiku);
          },
        },
      },
      article,
      available,
    );
    assertEquals(result.model, HAIKU_FALLBACK_MODEL);
    assertEquals(calls, [LUNA_MODEL, HAIKU_FALLBACK_MODEL]);
    assertEquals(available.used, 2);
  } finally {
    globalThis.setTimeout = original;
  }
});

Deno.test("an invalid primary response cannot consume the slot reserved for fallback", async () => {
  const calls: string[] = [];
  const available = budget(2);
  const result = await summarizeThroughGateway(
    {
      AI: {
        run(model) {
          calls.push(model);
          return Promise.resolve(
            model === LUNA_MODEL ? { status: "completed", output: [] } : haiku,
          );
        },
      },
    },
    article,
    available,
  );
  assertEquals(result.model, HAIKU_FALLBACK_MODEL);
  assertEquals(calls, [LUNA_MODEL, HAIKU_FALLBACK_MODEL]);
  assertEquals(available.used, 2);
});
