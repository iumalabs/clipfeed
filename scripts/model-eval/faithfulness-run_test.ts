import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { EvalDataset } from "./dataset.ts";
import { faithfulnessModels, runFaithfulnessEval } from "./faithfulness-run.ts";
import { renderFaithfulnessReport } from "./faithfulness-report.ts";

Deno.test("faithfulness runner compares the production judge and Clef with private Gateway requests", async () => {
  const dataset: EvalDataset = {
    version: "fixture-1",
    sampledAt: "2026-12-12T00:00:00Z",
    articles: [{
      id: "article-1",
      title: "Fixture article",
      source: "fixture.test",
      originalLanguage: "en",
      text: "Source confirms the event. It does not mention the date.",
      textSha256: "fixture-hash",
      split: "pilot",
      requiredFacts: [],
      claims: [
        { text: "The event happened.", verdict: "supported", evidence: "confirms the event" },
        { text: "The event happened in June.", verdict: "unsupported" },
      ],
    }],
  };
  const models = faithfulnessModels;
  const requests: Array<Record<string, unknown>> = [];
  const run = await runFaithfulnessEval(
    { account: "account", token: "secret", gateway: "private-eval" },
    dataset,
    models.map((model) => model.id),
    (input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push(body);
      const modelInput = body.input as Record<string, unknown>;
      const headers = new Headers(init?.headers);
      assertEquals(headers.get("cf-aig-gateway-id"), "private-eval");
      assertEquals(headers.get("cf-aig-skip-cache"), "true");
      assertEquals(headers.get("cf-aig-collect-log-payload"), "false");
      assertStringIncludes(String(input), "/accounts/account/ai/run");
      if (body.model === models[0].id) {
        return Promise.resolve(Response.json({
          result: {
            response: JSON.stringify({
              claims: [
                { i: 1, verdict: "supported", evidence: "confirms the event" },
                { i: 2, verdict: "unsupported", evidence: "" },
              ],
              notes: "",
            }),
          },
        }));
      }
      assertEquals(
        modelInput.model,
        body.model === "@cf/cloudflare/clef-flash" ? "clef-flash" : "clef",
      );
      return Promise.resolve(Response.json({
        result: {
          model: modelInput.model,
          answers: {
            c1: { type: "choice", choice: "supported", confidence: 0.9 },
            c2: { type: "choice", choice: "unsupported", confidence: 0.8 },
          },
          usage: { input_tokens: 10, output_tokens: 0 },
        },
      }));
    },
    2,
  );

  assertEquals(requests.length, 3);
  assertEquals(run.cases.length, 3);
  assertEquals(run.cases[0].attempts[0].http, 200);
  assertEquals(run.cases[1].attempts[0].data?.model, "clef-flash");
  assertEquals(run.cases[2].attempts[0].data?.model, "clef");
  assertEquals(run.cases[2].attempts[0].data?.usage, { input_tokens: 10, output_tokens: 0 });
  const html = renderFaithfulnessReport(run);
  assertStringIncludes(html, "2/2");
});

Deno.test("faithfulness runner rejects unknown and duplicate models", async () => {
  const dataset: EvalDataset = {
    version: "fixture-1",
    sampledAt: "2026-12-12T00:00:00Z",
    articles: [{
      id: "article-1",
      title: "Fixture article",
      source: null,
      originalLanguage: "en",
      text: "Source text",
      textSha256: "fixture-hash",
      split: "pilot",
      requiredFacts: [],
      claims: [{ text: "Claim", verdict: "unsupported" }],
    }],
  };
  await assertRejects(() =>
    runFaithfulnessEval({ account: "a", token: "t", gateway: "g" }, dataset, ["unknown"])
  );
  const firstId = faithfulnessModels[0].id;
  await assertRejects(() =>
    runFaithfulnessEval({ account: "a", token: "t", gateway: "g" }, dataset, [firstId, firstId])
  );
});

async function assertRejects(callback: () => Promise<unknown>): Promise<void> {
  let rejected = false;
  try {
    await callback();
  } catch {
    rejected = true;
  }
  assert(rejected);
}
