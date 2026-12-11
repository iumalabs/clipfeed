import { assertEquals, assertRejects } from "@std/assert";
import { readDataset, sampleD1 } from "./dataset.ts";

Deno.test("D1 pilot selects metadata first, then fetches only selected source texts", async () => {
  const calls: Array<{ sql: string; params: string[] }> = [];
  const fetcher: typeof fetch = (_input, init) => {
    const query = JSON.parse(String(init?.body));
    calls.push(query);
    const results = calls.length === 1
      ? [
        { id: "long", chars: 15_000, source: "B", lang_original: "en" },
        { id: "short", chars: 800, source: "A", lang_original: "ru" },
        { id: "other", chars: 6_000, source: "C", lang_original: "fr" },
      ]
      : [
        { id: "long", title: "Long", source: "B", lang_original: "en", full_text: "long text" },
        { id: "short", title: "Short", source: "A", lang_original: "ru", full_text: "short text" },
      ];
    return Promise.resolve(Response.json({ success: true, result: [{ success: true, results }] }));
  };
  const dataset = await sampleD1({ account: "test", token: "token" }, "database", 2, fetcher);
  assertEquals(calls[0].params, []);
  assertEquals(calls[0].sql.includes("AS chars"), true);
  assertEquals(calls[1].params, ["short", "long"]);
  assertEquals(dataset.articles.map(({ id }) => id), ["short", "long"]);
  assertEquals(await readDataset(dataset), dataset);
  dataset.articles[0].text = "changed";
  await assertRejects(() => readDataset(dataset), Error, "Source hash does not match");
});
