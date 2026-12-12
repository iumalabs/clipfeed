import { assert, assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import type { RankerDataset } from "./ranker-dataset.ts";
import { renderRankerReport, renderRankerReview } from "./ranker-report.ts";
import { runRankerEval } from "./ranker-run.ts";

const dataset: RankerDataset = {
  version: "fixture-1",
  sampledAt: "2026-12-12T00:00:00Z",
  interests: "Engineering",
  pickCount: 1,
  topicVocabulary: ["programming", "other"],
  sourceIds: ["example"],
  inputStage: "production-filtered-pool",
  limitations: [],
  recentTitles: ["Astronomy physics"],
  candidates: Array.from({ length: 21 }, (_, index) => ({
    id: `c${index}`,
    sourceId: "example",
    discoverySource: "example.test",
    title: index === 0 ? "Astronomy physics" : `Programming ${index}`,
    url: `https://example.test/${index}`,
    snippet: "Article preview",
    publishedAt: null,
    relevance: null,
    topic: null,
    reviewNotes: null,
  })),
};

const access = { account: "fixture", token: "fixture", gateway: "fixture" };

Deno.test("ranker retries truncated Haiku and records actual Clef calls and fallback separately", async () => {
  const requests = new Map<string, number>();
  const budgets: number[] = [];
  const run = await runRankerEval(access, dataset, (input, init) => {
    const path = new URL(String(input)).pathname;
    const body = JSON.parse(String(init?.body));
    requests.set(path, (requests.get(path) ?? 0) + 1);
    assertEquals(new Headers(init?.headers).get("cf-aig-collect-log-payload"), "false");
    if (path.endsWith("/messages")) {
      assertEquals(body.thinking, { type: "disabled" });
      budgets.push(body.max_tokens);
      const first = budgets.length === 1;
      return Promise.resolve(Response.json({
        content: [{
          type: "text",
          text: first ? "[{" : JSON.stringify([{ i: "c2", topic: "programming" }]),
        }],
        usage: { input_tokens: 10, output_tokens: first ? 400 : 20 },
      }));
    }
    if (path.endsWith("/clef-flash")) return Promise.resolve(new Response(null, { status: 503 }));
    const ids = JSON.parse(body.state).candidates as Array<{ id: string }>;
    return Promise.resolve(Response.json({
      result: {
        answers: Object.fromEntries(ids.map(({ id }, index) => [
          `candidate_${index + 1}`,
          { choice: id === "c20" ? "programming" : "skip", confidence: 0.9 },
        ])),
        usage: { input_tokens: 10 },
      },
    }));
  });

  assertEquals(budgets, [400, 1200]);
  assertEquals(run.models.map(({ attempts }) => attempts), [2, 0, 2, 2, 1]);
  assertEquals([...requests.values()], [2, 2, 2, 1]);
  assertEquals(run.models.map(({ selectedIds }) => selectedIds), [
    ["c2"],
    ["c1"], // The first candidate was a duplicate of a recent saved article.
    ["c20"],
    ["c20"],
    [],
  ]);
  assertEquals(run.models[2].inputTokens, 20);
});

Deno.test("ranker blind review omits picks and legacy comparison attributes fallback correctly", async () => {
  const run = await runRankerEval(
    access,
    dataset,
    () => Promise.resolve(new Response(null, { status: 503 })),
  );
  const [haiku, fallback, clef] = run.models;
  assertEquals(haiku.selectedIds, []);
  assertEquals(fallback.selectedIds, ["c1"]);
  const legacy = {
    version: 1,
    dataset,
    models: [{ ...haiku, selectedIds: fallback.selectedIds }, clef],
  };
  const review = renderRankerReview({
    ...dataset,
    candidates: dataset.candidates.map((candidate) => ({
      ...candidate,
      reviewNotes: "result hint",
    })),
    models: legacy.models,
  });
  assertStringIncludes(review, "Export review JSON");
  assert(!review.includes(haiku.name));
  assert(!review.includes("result hint"));
  const labels = {
    version: 1,
    datasetVersion: dataset.version,
    reviews: { c1: { relevance: "relevant", topic: "programming" } },
  };
  const comparison = renderRankerReport(legacy, labels);
  assertStringIncludes(comparison, "Deterministic fallback (legacy run)");
  assertStringIncludes(comparison, "not recorded");
  assertStringIncludes(comparison, "<td>—</td><td>1</td><td>—</td>");
  assertStringIncludes(comparison, "1/1 (100%)");
  assertThrows(() => renderRankerReport(legacy, { ...labels, datasetVersion: "other" }));
});
