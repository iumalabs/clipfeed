import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  compareSuiteRuns,
  type EvalCase,
  type EvalDataset,
  type Metrics,
  renderComparisonReport,
  renderSuiteReport,
  runSuite,
  type SuiteAdapter,
  summarizeRun,
  type VariantSpec,
} from "./mod.ts";

interface Case extends EvalCase<{ prompt: string }, { expected: string }, { note: string }> {}

const suite: SuiteAdapter<Case, { text: string }, Metrics> = {
  id: "fixture.suite",
  version: "2",
  metrics: [{ key: "correct", label: "Correct", aggregation: "mean", format: "percent" }],
  validateDataset(raw) {
    return raw as EvalDataset<Case["input"], Case["reference"], Case["criteria"]>;
  },
  buildRequest({ case: item }) {
    return { system: "sys", user: item.input.prompt, maxTokens: 10 };
  },
  evaluateReply({ reply }) {
    if (reply.text === "bad") return { output: null, violations: ["bad"] };
    return { output: { text: reply.text } };
  },
  shouldRetry() {
    return false;
  },
  grade({ case: item, output }) {
    return output ? { correct: output.text === item.reference.expected ? 1 : 0 } : null;
  },
};

const dataset: EvalDataset<Case["input"], Case["reference"], Case["criteria"]> = {
  version: "ds-1",
  cases: [
    {
      id: "c1",
      input: { prompt: "<script>alert(1)</script>" },
      reference: { expected: "yes" },
      criteria: { note: "first" },
    },
    {
      id: "c2",
      input: { prompt: "two" },
      reference: { expected: "no" },
      criteria: { note: "second" },
    },
  ],
};

function variant(id: string, name: string): VariantSpec {
  return {
    id,
    name,
    model: {
      id: `model/${id}`,
      provider: "fixture",
      inputPricePerMillion: 1,
      outputPricePerMillion: 3,
    },
    prompt: { id: "p", version: "v1", sha256: "hash" },
    parameters: { temperature: 0 },
  };
}

Deno.test("summarizeRun: distinguishes missing usage/cost from reported zero and aggregates suite metrics", async () => {
  const run = await runSuite({
    suite,
    dataset,
    variants: [variant("zero", "Zero"), variant("missing", "Missing")],
    invoke: (request) => {
      const isMissing = request.model.id === "model/missing";
      const text = request.user.startsWith("<script>") ? "yes" : "no";
      return Promise.resolve({
        text,
        inputTokens: isMissing ? null : 0,
        outputTokens: isMissing ? null : 0,
        ...(isMissing ? {} : { measuredUsd: 0 }),
      });
    },
  });
  const summaries = summarizeRun(run);
  const zero = summaries.find((item) => item.variantId === "zero")!;
  const missing = summaries.find((item) => item.variantId === "missing")!;
  assertEquals(zero.valid, 2);
  assertEquals(zero.firstPassValid, 2);
  assertEquals(zero.usage.inputTokens, 0);
  assertEquals(zero.cost.estimatedUsd, 0);
  assertEquals(zero.cost.measuredUsd, 0);
  assertEquals(zero.metrics.correct.value, 1);
  assertEquals(zero.metrics.correct.reportedCases, 2);
  assertEquals(missing.usage.inputTokens, null);
  assertEquals(missing.usage.missingInputAttempts, 2);
  assertEquals(missing.cost.estimatedUsd, null);
  assertEquals(missing.cost.missingEstimatedAttempts, 2);
  assertEquals(missing.metrics.correct.value, 1);
});

Deno.test("compareSuiteRuns: compares baseline and candidate on identical inputs and escapes HTML", async () => {
  const baseline = await runSuite({
    suite,
    dataset,
    variants: [variant("base", "Baseline")],
    invoke: (request) =>
      Promise.resolve({
        text: request.user.startsWith("<script>") ? "yes" : "bad",
        inputTokens: 10,
        outputTokens: 5,
      }),
  });
  const candidate = await runSuite({
    suite,
    dataset,
    variants: [variant("cand", "Candidate")],
    invoke: (request) =>
      Promise.resolve({
        text: request.user.startsWith("<script>") ? "yes" : "no",
        inputTokens: 20,
        outputTokens: 5,
        measuredUsd: 0.5,
      }),
  });
  const comparison = compareSuiteRuns(baseline, candidate);
  assertEquals(comparison.baseline.summary.valid, 1);
  assertEquals(comparison.candidate.summary.valid, 2);
  assertEquals(comparison.cases.length, 2);
  const html = renderComparisonReport(comparison);
  assert(html.includes("Baseline vs. candidate"));
  assert(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert(!html.includes("<script>alert(1)</script>"));
  assert(html.includes("$0.00007"));
  assert(html.includes("$1.00000"));
  assert(html.includes("Correct"));
  assert(html.includes("100.0%"));

  const different = await runSuite({
    suite,
    dataset: { ...dataset, cases: [dataset.cases[0]] },
    variants: [variant("cand", "Candidate")],
    invoke: () => Promise.resolve({ text: "yes" }),
  });
  assertThrows(() => compareSuiteRuns(baseline, different), Error, "identical dataset");
  assertThrows(
    () =>
      compareSuiteRuns(baseline, candidate, {
        baselineVariantId: "missing",
      }),
    Error,
    "missing",
  );
});

Deno.test("renderSuiteReport: renders standalone metadata, metrics and cases safely", async () => {
  const run = await runSuite({
    suite,
    dataset,
    variants: [variant("base", "Baseline")],
    invoke: (request) =>
      Promise.resolve({
        text: request.user.startsWith("<script>") ? "yes" : "no",
        inputTokens: 0,
        outputTokens: 0,
      }),
  });
  const html = renderSuiteReport(run);
  assert(html.includes("fixture.suite@2"));
  assert(html.includes("ds-1"));
  assert(html.includes(run.dataset.sha256));
  assert(html.includes("Baseline"));
  assert(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert(!html.includes("<script>alert(1)</script>"));
  assert(html.includes("model/base"));
  assert(html.includes("fixture"));
  assertThrows(() => renderSuiteReport({ ...run, format: "legacy" as "iuma-eval-run/1" }));
});
