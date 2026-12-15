import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  type CloudflareModelSpec,
  createCloudflareInvoker,
  DEFAULT_EVAL_METADATA,
  evalInferenceHeaders,
  requestCloudflareModel,
} from "./cloudflare.ts";

const access = { account: "acct", token: "tok", gateway: "gw" };

Deno.test("requestCloudflareModel: maps protocols, usage and provider headers", async () => {
  const model: CloudflareModelSpec = {
    id: "fixture/model",
    provider: "fixture",
    protocol: "messages",
  };
  const reply = await requestCloudflareModel(
    access,
    model,
    "System",
    "User",
    42,
    (input, init) => {
      assert(String(input).endsWith("/accounts/acct/ai/v1/messages"));
      const headers = new Headers(init?.headers);
      assertEquals(headers.get("cf-aig-gateway-id"), "gw");
      assertEquals(headers.get("cf-aig-collect-log-payload"), "false");
      assertEquals(headers.get("cf-aig-allowed-providers"), "fixture");
      assertEquals(headers.get("anthropic-version"), "2023-06-01");
      assertEquals(JSON.parse(String(init?.body)).max_tokens, 42);
      return Promise.resolve(Response.json({
        model: "fixture/returned",
        content: [{ type: "text", text: "hello" }],
        usage: { input_tokens: 3, output_tokens: 4 },
      }));
    },
  );
  assertEquals(reply.text, "hello");
  assertEquals(reply.returnedModel, "fixture/returned");
  assertEquals(reply.provider, "fixture");
  assertEquals(reply.httpStatus, 200);
  assertEquals(reply.inputTokens, 3);
  assertEquals(reply.outputTokens, 4);
});

Deno.test("requestCloudflareModel: chat and workers response extraction", async () => {
  const chat = await requestCloudflareModel(
    access,
    { id: "chat/model", provider: "p", protocol: "chat" },
    "s",
    "u",
    5,
    () => Promise.resolve(Response.json({ choices: [{ message: { content: "chat text" } }] })),
  );
  assertEquals(chat.text, "chat text");
  const workers = await requestCloudflareModel(
    access,
    { id: "@cf/model", provider: "workers-ai", protocol: "workers" },
    "s",
    "u",
    5,
    () => Promise.resolve(Response.json({ result: { response: "workers text" } })),
  );
  assertEquals(workers.text, "workers text");
});

Deno.test("requestCloudflareModel: exposes safe error code/reason and structured errors", async () => {
  const model: CloudflareModelSpec = {
    id: "fixture/model",
    provider: "fixture",
    protocol: "responses",
  };
  await assertRejects(
    () =>
      requestCloudflareModel(
        access,
        model,
        "s",
        "u",
        5,
        () =>
          Promise.resolve(
            Response.json({ success: false, errors: [{ code: 2052 }] }, { status: 402 }),
          ),
      ),
    Error,
    "HTTP 402, code 2052, reason insufficient_balance",
  );
  await assertRejects(
    () =>
      requestCloudflareModel(
        access,
        model,
        "s",
        "u",
        5,
        () => Promise.resolve(Response.json({ success: false, error: { code: "2021" } })),
      ),
    Error,
    "code 2021, reason payment_error",
  );
  await assertRejects(
    () =>
      requestCloudflareModel(
        access,
        model,
        "s",
        "u",
        5,
        () => Promise.resolve(new Response("bad", { status: 500 })),
      ),
    Error,
    "HTTP 500",
  );
});

Deno.test("createCloudflareInvoker and headers include custom metadata", async () => {
  const headers = evalInferenceHeaders(access);
  assert(headers.get("cf-aig-metadata")?.includes(String(DEFAULT_EVAL_METADATA.app)));
  const invoke = createCloudflareInvoker(access, (_input, init) => {
    const sent = new Headers(init?.headers);
    assert(sent.get("cf-aig-metadata")?.includes("suite"));
    return Promise.resolve(Response.json({ choices: [{ message: { content: "ok" } }] }));
  });
  const reply = await invoke({
    model: { id: "fixture/chat", provider: "fixture" },
    system: "s",
    user: "u",
    maxTokens: 5,
    metadata: { suite: "summary" },
  });
  assertEquals(reply.text, "ok");
});
