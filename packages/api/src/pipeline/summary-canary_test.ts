import { assert, assertEquals, assertRejects } from "@std/assert";
import { LUNA_MODEL, SUMMARY_FALLBACK_MODEL } from "./ai-gateway.ts";
import { SummaryBudgetExhausted } from "./cost-guard.ts";
import { FEW_SHOT_EXAMPLE_SUMMARY } from "./summarize.ts";
import { generateSummary } from "./summary-canary.ts";

const article = {
  title: "Storage plan increases",
  text: "A storage provider raised its prices.",
};
const validText = JSON.stringify(FEW_SHOT_EXAMPLE_SUMMARY);
const luna = {
  status: "completed",
  output: [{ type: "message", content: [{ type: "output_text", text: validText }] }],
};
const haiku = {
  stop_reason: "end_turn",
  content: [{ type: "thinking", thinking: "" }, { type: "text", text: validText }],
};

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

Deno.test("summary runs Luna through the Gateway and refunds unused fallback", async () => {
  const available = budget(2);
  const calls: string[] = [];
  const result = await generateSummary(
    {
      CF_AI_GATEWAY_ID: "testing-gateway",
      AI: {
        run(model, payload, options) {
          calls.push(model);
          assertEquals(options?.gateway.id, "testing-gateway");
          assertEquals(options?.gateway.collectLog, false);
          assertEquals(options?.gateway.metadata?.route, "summary");
          const { store, text } = payload as {
            store: boolean;
            text: { format: Record<string, unknown> & { schema: Record<string, unknown> } };
          };
          assertEquals(store, false);
          assertEquals([text.format.type, text.format.strict], ["json_schema", true]);
          assertEquals(text.format.schema.required, [
            "title_ru",
            "tldr_ru",
            "lang_original",
            "body_ru",
            "bullets_ru",
            "tags",
          ]);
          const { body_ru } = text.format.schema.properties as {
            body_ru: { minItems: number; maxItems: number };
          };
          assertEquals([body_ru.minItems, body_ru.maxItems], [2, 2]);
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

for (const valid of [true, false]) {
  Deno.test(`one slot goes to Luna exactly once (${valid ? "valid" : "invalid"} output)`, async () => {
    const calls: string[] = [];
    const env = {
      AI: {
        run(model: string) {
          calls.push(model);
          return Promise.resolve(valid ? luna : { status: "completed", output: [] });
        },
      },
    };
    const one = budget(1);
    const reservations: number[] = [];
    const limited = {
      ...one,
      reserve(calls: number) {
        reservations.push(calls);
        return one.reserve(calls);
      },
    };
    if (valid) assertEquals((await generateSummary(env, article, limited)).model, LUNA_MODEL);
    else {
      await assertRejects(
        () => generateSummary(env, article, limited),
        Error,
        "summary validation:",
      );
    }
    await assertRejects(() => generateSummary(env, article, budget(0)), SummaryBudgetExhausted);
    assertEquals(calls, [LUNA_MODEL]);
    assertEquals(reservations, [2, 1]);
    assertEquals(one.used, 1);
  });
}

for (const first of ["provider failure", "invalid response"] as const) {
  Deno.test(`summary falls back to Haiku after ${first}`, async () => {
    const calls: string[] = [];
    const available = budget(3);
    const result = await generateSummary(
      {
        AI: {
          run(model, payload, options) {
            calls.push(model);
            assert(JSON.stringify(payload).includes("unsupported claim"));
            if (model === SUMMARY_FALLBACK_MODEL) {
              assertEquals(options?.gateway.metadata?.role, "fallback");
              const input = payload as { output_config: unknown; text?: unknown };
              assertEquals(input.output_config, { effort: "low" });
              assertEquals(input.text, undefined);
              return Promise.resolve(haiku);
            }
            assertEquals(options?.gateway.metadata?.route, "summary-remediation");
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
    assertEquals(calls, [...primary, SUMMARY_FALLBACK_MODEL]);
    assertEquals(available.used, calls.length);
    assertEquals(result.model, SUMMARY_FALLBACK_MODEL);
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
    const result = await generateSummary(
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
    assertEquals(result.model, SUMMARY_FALLBACK_MODEL);
    assertEquals(calls, [LUNA_MODEL, SUMMARY_FALLBACK_MODEL]);
    assertEquals(available.used, 2);
  } finally {
    globalThis.setTimeout = original;
  }
});

Deno.test("an invalid primary response cannot consume the slot reserved for fallback", async () => {
  const calls: string[] = [];
  const available = budget(2);
  const result = await generateSummary(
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
  assertEquals(result.model, SUMMARY_FALLBACK_MODEL);
  assertEquals(calls, [LUNA_MODEL, SUMMARY_FALLBACK_MODEL]);
  assertEquals(available.used, 2);
});
