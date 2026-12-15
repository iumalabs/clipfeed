import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { FEW_SHOT_EXAMPLE_SUMMARY } from "../../packages/api/src/pipeline/summarize.ts";
import {
  compareSuiteRuns,
  renderComparisonReport,
  runSuite,
  scoreRun,
  type SuiteRun,
  summarizeRun,
} from "../../packages/eval/src/mod.ts";
import { sha256 } from "../../packages/eval/src/util.ts";
import type { EvalDataset as LegacyEvalDataset } from "./dataset.ts";
import { models } from "./providers.ts";
import { createSummaryVariants, summarySuite, toSummaryDataset } from "./summary-suite.ts";
import {
  createSlangBotVariants,
  SAMPLE_SLANGBOT_DATASET,
  slangBotEntrySuite,
} from "./slangbot-suite.ts";

async function summaryFixture(): Promise<LegacyEvalDataset> {
  const text = "A short fixture article that confirms the event happened on Tuesday.";
  return {
    version: "summary-suite-fixture-v1",
    sampledAt: "2026-12-14T00:00:00.000Z",
    articles: [{
      id: "article-1",
      title: "Fixture article",
      source: "fixture.test",
      originalLanguage: "en",
      text,
      textSha256: await sha256(text),
      split: "pilot",
      requiredFacts: ["The event happened", "It happened on Tuesday"],
      claims: [],
    }],
  };
}

Deno.test("ClipFeed summary and SlangBot entry suites share one runner and run format", async () => {
  const legacy = await summaryFixture();
  const model = models[0];
  const summaryVariants = await createSummaryVariants([model.id], ["ru"]);
  let summaryCalls = 0;
  const summaryRun = await runSuite({
    suite: summarySuite,
    dataset: toSummaryDataset(legacy),
    variants: summaryVariants,
    invoke: () => {
      summaryCalls++;
      return Promise.resolve({
        text: summaryCalls === 1 ? "not json" : JSON.stringify(FEW_SHOT_EXAMPLE_SUMMARY),
        returnedModel: model.id,
        inputTokens: 100,
        outputTokens: 50,
        measuredUsd: 0.001,
      });
    },
    runId: "summary-run",
  });

  const slangModels = [{
    id: model.id,
    name: model.name,
    provider: model.provider,
    protocol: model.protocol,
    inputPricePerMillion: model.inputPrice,
    outputPricePerMillion: model.outputPrice,
  }];
  const slangVariants = await createSlangBotVariants(slangModels);
  const slangRun = await runSuite({
    suite: slangBotEntrySuite,
    dataset: await slangBotEntrySuite.validateDataset(SAMPLE_SLANGBOT_DATASET),
    variants: slangVariants,
    invoke: (request) => {
      const phrase = request.user.includes("rizz") ? "rizz" : "ghostlighting";
      return Promise.resolve({
        text: JSON.stringify({
          entry: phrase,
          definition: phrase === "rizz"
            ? "Charisma or charm."
            : "Ghosting someone and then gaslighting them.",
          translation: phrase === "rizz"
            ? "обаяние, харизма"
            : "исчезнуть и сделать вид, что всё в порядке",
          examples: ["Example sentence."],
        }),
        returnedModel: model.id,
        inputTokens: 40,
        outputTokens: 30,
      });
    },
    runId: "slang-run",
  });

  for (const run of [summaryRun, slangRun]) {
    assertEquals(run.format, "iuma-eval-run/1");
    assertEquals(run.suite.version, "1");
    assertEquals(run.cases.length, run.dataset.cases.length * run.variants.length);
    assert(run.cases.every((row) => row.attempts.length >= 1));
    assert(run.cases.every((row) => row.output !== null && row.metrics !== null));
  }
  assertEquals(summaryRun.suite.id, "clipfeed.summary");
  assertEquals(slangRun.suite.id, "slangbot.entry");
  assertEquals(summaryRun.cases[0].attempts.length, 2);
  assertEquals(summaryRun.cases[0].attempts[0].violations.length > 0, true);
  assertEquals(summaryRun.cases[0].status, "valid");
  assertEquals(slangRun.dataset.cases.length, 2);
  assertEquals(slangRun.cases[0].metrics?.entryMatch, 1);
  assert(summaryRun.variants[0].prompt.sha256.length === 64);
  assert(slangRun.variants[0].prompt.sha256.length === 64);
});

Deno.test("summary suite compares baseline and candidate by suite metrics, attempts, latency and cost", async () => {
  const legacy = await summaryFixture();
  const model = models[0];
  const variants = await createSummaryVariants([model.id], ["ru"]);
  const dataset = toSummaryDataset(legacy);
  let calls = 0;
  const baseline = await runSuite({
    suite: summarySuite,
    dataset,
    variants,
    invoke: () => {
      calls++;
      return Promise.resolve({
        text: calls === 1 ? "invalid" : JSON.stringify(FEW_SHOT_EXAMPLE_SUMMARY),
        inputTokens: 100,
        outputTokens: 50,
      });
    },
  });
  const candidate = await runSuite({
    suite: summarySuite,
    dataset,
    variants: [{ ...variants[0], id: "candidate", name: "Candidate" }],
    invoke: () =>
      Promise.resolve({
        text: JSON.stringify(FEW_SHOT_EXAMPLE_SUMMARY),
        inputTokens: 80,
        outputTokens: 40,
        measuredUsd: 0.002,
      }),
  });
  const comparison = compareSuiteRuns(baseline, candidate);
  assertEquals(comparison.baseline.summary.firstPassValid, 0);
  assertEquals(comparison.candidate.summary.firstPassValid, 1);
  assertEquals(comparison.baseline.summary.attempts, 2);
  assertEquals(comparison.candidate.summary.attempts, 1);
  assert(comparison.candidate.summary.cost.measuredUsd !== null);
  const html = renderComparisonReport(comparison);
  assertStringIncludes(html, "TL;DR characters");
  assertStringIncludes(html, "Attempts");
  assertStringIncludes(html, "Estimated cost");
  assertStringIncludes(html, "Measured cost");
});

Deno.test("SlangBot or ClipFeed suite imports never cross product code", async () => {
  const summarySource = await Deno.readTextFile(new URL("./summary-suite.ts", import.meta.url));
  const slangSource = await Deno.readTextFile(new URL("./slangbot-suite.ts", import.meta.url));
  assert(!summarySource.includes("slangbot"));
  assert(!slangSource.includes("packages/api"));
  assert(!slangSource.includes("./summary-suite"));
  assert(!slangSource.includes("./run.ts"));
  assert(!slangSource.includes("./providers.ts"));
  assert(!slangSource.includes("./dataset.ts"));
  assert(!slangSource.includes("telegram"));
  assert(!summarySource.includes("telegram"));
});

Deno.test("summary scoring applies review semantics to captured outputs without new model calls", async () => {
  const legacy = await summaryFixture();
  const model = models[0];
  const variants = await createSummaryVariants([model.id], ["ru"]);
  const dataset = toSummaryDataset(legacy);
  const run: SuiteRun = await runSuite({
    suite: summarySuite,
    dataset,
    variants,
    invoke: () =>
      Promise.resolve({
        text: JSON.stringify(FEW_SHOT_EXAMPLE_SUMMARY),
        inputTokens: 10,
        outputTokens: 5,
      }),
  });
  const reviews = [{
    articleId: "article-1",
    modelId: model.id,
    language: "ru",
    coveredFactIndices: [0, 1],
    errors: ["One unsupported detail"],
  }];
  const scored = scoreRun(run, summarySuite, { reviews });
  assertEquals(scored.cases[0].metrics?.factCoverage, 1);
  assertEquals(scored.cases[0].metrics?.materialErrors, 1);
  const summary = summarizeRun(scored)[0];
  assertEquals(summary.metrics.requiredFactsCovered.value, 2);
  assertEquals(summary.metrics.materialErrors.value, 1);

  const partially = scoreRun(run, summarySuite, {
    reviews: [{ ...reviews[0], coveredFactIndices: [0], errors: [] }],
  });
  assertEquals(partially.cases[0].metrics?.factCoverage, 0.5);
  assertEquals(partially.cases[0].metrics?.materialErrors, 0);

  const invalidIndex = [{
    ...reviews[0],
    coveredFactIndices: [4],
  }];
  let threw = false;
  try {
    scoreRun(run, summarySuite, { reviews: invalidIndex });
  } catch {
    threw = true;
  }
  assertEquals(threw, true);
});

Deno.test("summary runner snapshot and replay remain independent of production storage and Telegram", async () => {
  const legacy = await summaryFixture();
  const model = models[0];
  const variants = await createSummaryVariants([model.id], ["ru"]);
  const generic = toSummaryDataset(legacy);
  const run = await runSuite({
    suite: summarySuite,
    dataset: generic,
    variants,
    invoke: () =>
      Promise.resolve({
        text: JSON.stringify(FEW_SHOT_EXAMPLE_SUMMARY),
        inputTokens: 10,
        outputTokens: 5,
      }),
  });
  assertEquals(run.dataset.version, legacy.version);
  assertEquals(run.dataset.sha256.length, 64);
  const source = await Deno.readTextFile(new URL("./run.ts", import.meta.url));
  assert(!source.includes("telegram"));
  assert(!source.includes("insertPendingArticle"));
  assert(!source.includes("enqueueArticleJob"));
});
