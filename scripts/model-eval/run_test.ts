import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { FEW_SHOT_EXAMPLE_SUMMARY } from "../../packages/api/src/pipeline/summarize.ts";
import { type EvalDataset, sha256 } from "./dataset.ts";
import { models, requestModel, requireUnifiedGateway } from "./providers.ts";
import { combineReportRuns, readReviews, renderReport } from "./report.ts";
import { runEval, summaryReplayModelIds, summaryReplayRequestTimeoutMs } from "./run.ts";

Deno.test("evaluator rejects BYOK and postpaid Gateways before inference", async () => {
  const access = { account: "account", token: "fixture", gateway: "clean" };
  const gateway = { authentication: true, byok_only: false, workers_ai_billing_mode: "unified" };
  const respond = (settings: unknown, keys: unknown): typeof fetch => (url, init) => {
    assertEquals(new Headers(init?.headers).get("authorization"), "Bearer fixture");
    assert(new URL(String(url)).pathname.startsWith("/client/v4/accounts/account/ai-gateway/"));
    return Promise.resolve(
      Response.json({ result: String(url).includes("provider_configs") ? keys : settings }),
    );
  };
  assertEquals(await requireUnifiedGateway(access, respond(gateway, [])), access);
  for (
    const [settings, keys] of [
      [gateway, [{ provider_slug: "anthropic" }]],
      [{ ...gateway, byok_only: true }, []],
      [{ ...gateway, workers_ai_billing_mode: "postpaid" }, []],
    ]
  ) {
    await assertRejects(
      () => requireUnifiedGateway(access, respond(settings, keys)),
      Error,
      "without BYOK",
    );
  }
});

Deno.test("summary eval uses the ClipFeed correction prompt and builds a safe HTML report", async () => {
  const source = "<script>alert('untrusted source')</script>";
  const dataset: EvalDataset = {
    version: "fixture-1",
    sampledAt: "2026-01-01T00:00:00Z",
    articles: [{
      id: "fixture",
      title: "Fixture <article>",
      originalLanguage: "en",
      source: null,
      text: source,
      textSha256: await sha256(source),
      split: "pilot",
      requiredFacts: ["One test fact"],
      claims: [],
    }],
  };
  const id = models[0].id;
  let attempts = 0;
  const run = await runEval(dataset, [id], ["ru"], (_model, _system, user) => {
    attempts++;
    assertStringIncludes(user, source);
    if (attempts === 2) {
      assertStringIncludes(user, "Your previous response did not meet these requirements");
    }
    return Promise.resolve({
      returnedModel: "fixture-haiku",
      inputTokens: 100,
      outputTokens: 100,
      estimatedUsd: 0.01,
      text: attempts === 1 ? "bad json" : JSON.stringify(FEW_SHOT_EXAMPLE_SUMMARY),
    });
  });
  assertEquals(attempts, 2);
  assert(run.cases[0].attempts[0].violations?.length);
  assert(run.cases[0].attempts[1].summary);
  const reviews = readReviews([{
    articleId: "fixture",
    modelId: id,
    language: "ru",
    coveredFactIndices: [0],
    errors: ["<bad claim>"],
  }], run);
  const html = renderReport(run, reviews);
  assertStringIncludes(html, "Fixture &lt;article&gt;");
  assertStringIncludes(html, "&lt;bad claim&gt;");
  assertStringIncludes(html, "$0.0200");
  assertStringIncludes(html, "Passed after retry");
  assert(!html.includes(source));

  const rerun = {
    ...run,
    createdAt: "2026-01-02T00:00:00Z",
    cases: [{ ...run.cases[0], attempts: run.cases[0].attempts.slice(1) }],
  };
  const combined = combineReportRuns(run, [rerun]);
  assertEquals(combined.cases, rerun.cases);
  assertEquals(combined.modelRunDates?.[id], rerun.createdAt);
  assertThrows(() => combineReportRuns(run, [{ ...rerun, promptSha256: "different" }]));
  assertThrows(() => combineReportRuns(run, [{ ...rerun, cases: [] }]));

  const replay = await runEval(
    dataset,
    [...summaryReplayModelIds],
    ["ru"],
    (_m, _s, _u, budget) => {
      assert(budget < run.tokenBudget);
      return Promise.resolve({
        returnedModel: null,
        inputTokens: 100,
        outputTokens: 100,
        estimatedUsd: 0.01,
        text: JSON.stringify(FEW_SHOT_EXAMPLE_SUMMARY),
      });
    },
    { recentReplay: true },
  );
  assertEquals(replay.mode, "recent-summary-replay");
  assertEquals(replay.requestTimeoutMs, summaryReplayRequestTimeoutMs);
  assertEquals(replay.cases.length, 2);
  assert(replay.cases.every((row) => row.attempts[0].summary));
});

Deno.test("five eval models use supported Cloudflare Gateway protocols and private payload logs", async () => {
  const endpoints = ["messages", "responses", "run", "run", "chat/completions"];
  const replies = [
    { content: [{ type: "text", text: "result" }] },
    { output: [{ content: [{ type: "output_text", text: "result" }] }] },
    { result: { response: "result", usage: { prompt_tokens: 10, completion_tokens: 20 } } },
    { result: { choices: [{ message: { content: "result" } }] } },
    { choices: [{ message: { content: "result", reasoning_content: "private reasoning" } }] },
  ];
  for (const [i, model] of models.entries()) {
    const reply = await requestModel(
      { account: "test", token: "fixture", gateway: "eval" },
      model,
      "System",
      "User",
      100,
      (input, init) => {
        assert(String(input).endsWith(`/${endpoints[i]}`));
        assertEquals(new Headers(init?.headers).get("cf-aig-collect-log-payload"), "false");
        assertEquals(JSON.parse(String(init?.body)).model, model.id);
        return Promise.resolve(Response.json(replies[i]));
      },
    );
    assertEquals(reply.text, "result");
  }
});

Deno.test("model errors retain Cloudflare error codes without exposing provider messages", async () => {
  const model = models.find((entry) => entry.id === "openai/gpt-6-luna")!;
  const error = await assertRejects(
    () =>
      requestModel(
        { account: "test", token: "fixture", gateway: "eval" },
        model,
        "System",
        "User",
        100,
        () =>
          Promise.resolve(
            Response.json({
              success: false,
              errors: [{
                code: 2052,
                message: "Insufficient unified billing balance; private detail",
              }],
            }, { status: 402 }),
          ),
      ),
    Error,
  );
  assertEquals(
    error.message,
    "Cloudflare inference failed (HTTP 402, code 2052, reason insufficient_balance).",
  );

  const providerError = await assertRejects(
    () =>
      requestModel(
        { account: "test", token: "fixture", gateway: "eval" },
        model,
        "System",
        "User",
        100,
        () =>
          Promise.resolve(
            Response.json({
              success: false,
              errors: [{
                code: 2021,
                message: "Payment error from model using BYOK: private detail",
              }],
            }, { status: 402 }),
          ),
      ),
    Error,
  );
  assertEquals(
    providerError.message,
    "Cloudflare inference failed (HTTP 402, code 2021, reason provider_payment_error).",
  );
});
