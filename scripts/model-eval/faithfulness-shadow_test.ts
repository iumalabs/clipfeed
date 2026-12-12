import { assertEquals, assertStringIncludes } from "@std/assert";
import { sampleFaithfulnessShadow } from "./faithfulness-shadow.ts";

Deno.test("shadow replay accepts only complete, consistent verdicts on unrepaired summaries", async () => {
  const stored = [1, 2, 3].map((i) => ({ i, verdict: "supported", evidence: "Source" }));
  const summary = { tldr_ru: "First", bullets_ru: ["Second"], body_ru: ["Third"] };
  const rows = [
    { id: "valid", claims: [...stored].reverse() },
    { id: "repaired", claims: stored, enforced: "2026-12-12T00:00:00Z" },
    { id: "extra", claims: [...stored, { ...stored[0], i: 4 }] },
    { id: "duplicate", claims: [stored[0], stored[0], stored[2]] },
    { id: "conflicting-gate", claims: stored, gate: "weak" },
  ].map(({ id, claims, enforced, gate }) => ({
    id,
    title: "Example",
    url: "https://example.com/article",
    status: "ready",
    source: null,
    lang_original: "en",
    added_at: "2026-12-12T00:00:00Z",
    full_text: "Source ".repeat(50),
    summary_json: JSON.stringify(summary),
    faithfulness_json: JSON.stringify({ claims }),
    faithfulness_verdict: gate ?? "pass",
    faithfulness_enforced_at: enforced ?? null,
  }));
  const dataset = await sampleFaithfulnessShadow(
    { account: "test", token: "fixture", gateway: "eval" },
    "test",
    rows.length,
    30,
    (_request, init) => {
      const { sql } = JSON.parse(String(init?.body));
      if (sql.includes("ORDER BY")) assertStringIncludes(sql, "faithfulness_enforced_at IS NULL");
      return Promise.resolve(
        Response.json({ success: true, result: [{ success: true, results: rows }] }),
      );
    },
  );
  assertEquals(dataset.articles.map(({ id }) => id), ["valid"]);
  assertEquals(dataset.articles[0].claims.map(({ production }) => production.i), [1, 2, 3]);
});
