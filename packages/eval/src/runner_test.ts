import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import {
  canonicalJson,
  type EvalCase,
  type EvalDataset,
  type Metrics,
  rerunSuite,
  runSuite,
  scoreRun,
  snapshotDataset,
  type SuiteAdapter,
  type VariantSpec,
} from "./mod.ts";

interface TestCase extends EvalCase<{ text: string }, { expected: string }, { limit: number }> {}

const testSuite: SuiteAdapter<TestCase, { value: string }, Metrics> = {
  id: "test.echo",
  version: "1",
  metrics: [
    { key: "matched", label: "Matched", aggregation: "mean", format: "percent" },
    { key: "chars", label: "Chars", aggregation: "sum" },
  ],
  validateDataset(raw) {
    const value = raw as EvalDataset<
      TestCase["input"],
      TestCase["reference"],
      TestCase["criteria"]
    >;
    return value;
  },
  buildRequest({ case: item, attempt, previousAttempt }) {
    return {
      system: "echo",
      user: attempt > 1 ? `retry:${previousAttempt?.violations[0] ?? ""}` : item.input.text,
      maxTokens: item.criteria.limit,
    };
  },
  evaluateReply({ reply }) {
    if (reply.text === "bad") {
      return { output: null, violations: ["bad reply"] };
    }
    return { output: { value: reply.text }, violations: [] };
  },
  shouldRetry({ attempt }) {
    return attempt.violations.length > 0 && attempt.error === null;
  },
  grade({ case: item, output }) {
    if (!output) return null;
    return {
      matched: output.value === item.reference.expected ? 1 : 0,
      chars: output.value.length,
    };
  },
};

const dataset: EvalDataset<TestCase["input"], TestCase["reference"], TestCase["criteria"]> = {
  version: "fixture-v1",
  metadata: { origin: "unit-test" },
  cases: [
    {
      id: "case-1",
      input: { text: "alpha" },
      reference: { expected: "alpha" },
      criteria: { limit: 100 },
    },
    {
      id: "case-2",
      input: { text: "beta" },
      reference: { expected: "other" },
      criteria: { limit: 100 },
    },
  ],
};

function variant(overrides: Partial<VariantSpec> = {}): VariantSpec {
  return {
    id: "echo-model",
    name: "Echo model",
    model: {
      id: "fixture/echo",
      provider: "fixture",
      inputPricePerMillion: 1,
      outputPricePerMillion: 2,
    },
    prompt: { id: "test.prompt", version: "v1", sha256: "abc" },
    parameters: {},
    maxAttempts: 2,
    ...overrides,
  };
}

Deno.test("snapshotDataset: hashes canonical dataset content and detects tampering", async () => {
  const snapshot = await snapshotDataset(dataset);
  assertEquals(snapshot.sha256.length, 64);
  assertEquals(
    canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }] }),
    canonicalJson({ a: [2, { c: 3, d: 4 }], b: 1 }),
  );
  await assertRejects(
    () => snapshotDataset({ ...dataset, version: "" }),
    Error,
    "version",
  );
  await assertRejects(
    () =>
      snapshotDataset({
        ...dataset,
        cases: [...dataset.cases, dataset.cases[0]],
      }),
    Error,
    "Duplicate",
  );
  await assertRejects(
    () =>
      snapshotDataset({
        ...dataset,
        cases: [{ id: "x" } as unknown as TestCase],
      }),
    Error,
    "input",
  );
  const tampered = { ...snapshot, dataset: undefined };
  const changed = {
    ...tampered,
    cases: [
      { ...snapshot.cases[0], input: { text: "changed" } },
      snapshot.cases[1],
    ],
  };
  await assertRejects(
    () =>
      runSuite({
        suite: testSuite,
        dataset: changed,
        variants: [variant()],
        invoke: () => Promise.reject(new Error("no")),
      }),
    Error,
    "hash",
  );
});

Deno.test("runSuite: records attempts, retries, usage, estimated and measured cost distinctly", async () => {
  const requests: Array<{ system: string; user: string; maxTokens: number }> = [];
  let call = 0;
  const run = await runSuite({
    suite: testSuite,
    dataset,
    variants: [
      variant(),
      variant({
        id: "zero-usage",
        name: "Zero usage",
        model: {
          id: "fixture/zero",
          provider: "fixture",
          inputPricePerMillion: 1,
          outputPricePerMillion: 1,
        },
      }),
    ],
    invoke: (request) => {
      requests.push({ system: request.system, user: request.user, maxTokens: request.maxTokens });
      call++;
      if (request.model.id === "fixture/zero") {
        return Promise.resolve({
          text: request.user === "alpha" ? "alpha" : "beta",
          returnedModel: "fixture/zero",
          inputTokens: 0,
          outputTokens: 0,
        });
      }
      if (call === 1) {
        return Promise.resolve({
          text: "bad",
          returnedModel: "fixture/echo",
          inputTokens: 10,
          outputTokens: 5,
          measuredUsd: 0.0001,
        });
      }
      return Promise.resolve({
        text: call === 2 ? "alpha" : "beta",
        returnedModel: "fixture/echo",
        inputTokens: 10,
        outputTokens: 5,
        measuredUsd: 0.0001,
      });
    },
    now: new Date("2026-01-01T00:00:00Z"),
    runId: "run-1",
  });
  assertEquals(run.format, "iuma-eval-run/1");
  assertEquals(run.runId, "run-1");
  assertEquals(run.suite, { id: "test.echo", version: "1" });
  assertEquals(run.baselineVariantId, "echo-model");
  assertEquals(run.cases.length, 4);
  assertEquals(run.metrics.length, 2);
  assertEquals(requests[1].user, "retry:bad reply");
  const first = run.cases[0];
  assertEquals(first.status, "valid");
  assertEquals(first.attempts.length, 2);
  assertEquals(first.attempts[0].violations, ["bad reply"]);
  assertEquals(first.attempts[0].cost.estimatedUsd, 0.00002);
  assertEquals(first.attempts[0].cost.measuredUsd, 0.0001);
  assertEquals(first.attempts[0].usage, { inputTokens: 10, outputTokens: 5 });
  assertEquals(first.metrics, { matched: 1, chars: 5 });
  const zero = run.cases[1];
  assertEquals(zero.attempts[0].usage, { inputTokens: 0, outputTokens: 0 });
  assertEquals(zero.attempts[0].cost.estimatedUsd, 0);
  assertEquals(zero.attempts[0].cost.measuredUsd, null);
});

Deno.test("runSuite: missing usage stays null rather than zero and failed requests are error status", async () => {
  const run = await runSuite({
    suite: testSuite,
    dataset,
    variants: [variant()],
    invoke: (request) => {
      if (request.user === "beta") return Promise.reject(new Error("upstream down"));
      return Promise.resolve({ text: "alpha" });
    },
  });
  const first = run.cases[0];
  assertEquals(first.status, "valid");
  assertEquals(first.attempts[0].usage, { inputTokens: null, outputTokens: null });
  assertEquals(first.attempts[0].cost.estimatedUsd, null);
  assertEquals(first.attempts[0].cost.measuredUsd, null);
  assertEquals(run.cases[1].status, "error");
  assertEquals(run.cases[1].error, "upstream down");
});

Deno.test("runSuite: validates variants, baseline and adapter parser errors", async () => {
  await assertRejects(
    () =>
      runSuite({
        suite: testSuite,
        dataset,
        variants: [],
        invoke: () => Promise.reject(new Error("x")),
      }),
    Error,
    "variant",
  );
  await assertRejects(
    () =>
      runSuite({
        suite: testSuite,
        dataset,
        variants: [variant()],
        baselineVariantId: "missing",
        invoke: () => Promise.reject(new Error("x")),
      }),
    Error,
    "Baseline",
  );
  const suite: SuiteAdapter<TestCase, { value: string }, Metrics> = {
    ...testSuite,
    evaluateReply() {
      throw new Error("parse exploded");
    },
  };
  const run = await runSuite({
    suite,
    dataset,
    variants: [variant({ maxAttempts: 1 })],
    invoke: () => Promise.resolve({ text: "alpha" }),
  });
  assertEquals(run.cases[0].status, "error");
  assertEquals(run.cases[0].attempts[0].error, "parse exploded");
});

Deno.test("scoreRun: reparses raw outputs and regrades without invoking a model", async () => {
  let calls = 0;
  const run = await runSuite({
    suite: testSuite,
    dataset,
    variants: [variant({ maxAttempts: 1 })],
    invoke: (request) => {
      calls++;
      return Promise.resolve({ text: request.user === "alpha" ? "alpha" : "wrong" });
    },
  });
  assertEquals(calls, 2);
  assertEquals(run.cases[1].metrics?.matched, 0);
  const rescored = scoreRun(run, testSuite);
  assertEquals(rescored.cases[1].metrics?.matched, 0);
  const original = testSuite.grade;
  const forgiving: SuiteAdapter<TestCase, { value: string }, Metrics> = {
    ...testSuite,
    grade(ctx) {
      return { ...(original(ctx) ?? {}), matched: 1 };
    },
  };
  const changed = scoreRun(run, forgiving, { scoredAt: new Date("2026-02-01T00:00:00Z") });
  assertEquals(changed.cases[1].metrics?.matched, 1);
  assert(changed.metadata?.scoredAt === "2026-02-01T00:00:00.000Z");
  assertThrows(() => scoreRun(run, { ...testSuite, id: "other" }));
  assertThrows(() => scoreRun({ ...run, format: "legacy" as "iuma-eval-run/1" }, testSuite));
});

Deno.test("rerunSuite: reuses the exact immutable snapshot for selected variants", async () => {
  const baseline = await runSuite({
    suite: testSuite,
    dataset,
    variants: [variant({ maxAttempts: 1 })],
    invoke: () => Promise.resolve({ text: "alpha" }),
  });
  const rerun = await rerunSuite(baseline, {
    suite: testSuite,
    variants: [variant({ id: "retry-model", name: "Retry", maxAttempts: 1 })],
    invoke: () => Promise.resolve({ text: "alpha" }),
  });
  assertEquals(rerun.dataset.sha256, baseline.dataset.sha256);
  assertEquals(rerun.variants.map((item) => item.id), ["retry-model"]);
  assertEquals(rerun.baselineVariantId, "retry-model");
  await assertRejects(
    () =>
      rerunSuite(baseline, {
        suite: { ...testSuite, id: "other.suite" },
        variants: [variant()],
        invoke: () => Promise.reject(new Error("x")),
      }),
    Error,
    "does not match",
  );
});
