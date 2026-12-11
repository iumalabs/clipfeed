import { type CloudflareAccess, cloudflareUrl, list, object } from "./dataset.ts";

type Protocol = "messages" | "responses" | "chat" | "workers";

interface Model {
  name: string;
  id: string;
  protocol: Protocol;
  provider: string;
  inputPrice: number;
  outputPrice: number;
  options?: Record<string, unknown>;
}

export const models: Model[] = [
  {
    name: "Haiku 4.5",
    id: "anthropic/claude-haiku-4.5",
    protocol: "messages",
    provider: "anthropic",
    inputPrice: 1,
    outputPrice: 5,
  },
  {
    name: "Haiku 5.5",
    id: "anthropic/claude-haiku-5.5",
    protocol: "messages",
    provider: "anthropic",
    inputPrice: 0.10,
    outputPrice: 0.50,
  },
  {
    name: "GPT‑6 Luna",
    id: "openai/gpt-6-luna",
    protocol: "responses",
    provider: "openai",
    inputPrice: 0.10,
    outputPrice: 0.50,
    options: { reasoning: { effort: "low" } },
  },
  {
    name: "Gemma 4",
    id: "@cf/google/gemma-4-26b-a4b-it",
    protocol: "workers",
    provider: "workers-ai",
    inputPrice: 0.10,
    outputPrice: 0.30,
    options: { chat_template_kwargs: { enable_thinking: false } },
  },
  {
    name: "DeepSeek V4.1 Flash",
    id: "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
    protocol: "workers",
    provider: "workers-ai",
    inputPrice: 0.30,
    outputPrice: 1.20,
    options: { reasoning_effort: "low" },
  },
  {
    name: "Kimi K3.1 Pro",
    id: "moonshotai/kimi-k3.1-pro",
    protocol: "chat",
    provider: "moonshot",
    inputPrice: 2,
    outputPrice: 10,
  },
];

export interface GatewayAccess extends CloudflareAccess {
  gateway: string;
}

export interface ModelReply {
  text: string;
  returnedModel: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  estimatedUsd: number | null;
}

function string(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function responseText(data: Record<string, unknown>, protocol: Protocol): string {
  switch (protocol) {
    case "responses":
      return string(data.output_text) ??
        list(data.output).flatMap((entry) =>
          list(object(entry).content).map(object).filter((entry) => entry.type === "output_text")
        ).map((entry) => string(entry.text) ?? "").join("");
    case "messages":
      return list(data.content).map(object).filter((entry) => entry.type === "text")
        .map((entry) => string(entry.text) ?? "").join("");
    default: {
      const message = object(object(list(data.choices)[0]).message);
      if (typeof message.content === "string") return message.content;
      if (typeof data.response === "string") return data.response;
      if (data.response && typeof data.response === "object") return JSON.stringify(data.response);
      return "";
    }
  }
}

export async function requestModel(
  access: GatewayAccess,
  model: Model,
  system: string,
  user: string,
  budget: number,
  fetcher = fetch,
): Promise<ModelReply> {
  const messages = [{ role: "system", content: system }, { role: "user", content: user }];
  let path: string;
  let body: Record<string, unknown>;
  switch (model.protocol) {
    case "messages":
      path = "/ai/v1/messages";
      body = { model: model.id, system, messages: messages.slice(1), max_tokens: budget };
      break;
    case "responses":
      path = "/ai/v1/responses";
      body = {
        model: model.id,
        input: messages,
        max_output_tokens: budget,
        store: false,
        ...model.options,
      };
      break;
    case "chat":
      path = "/ai/v1/chat/completions";
      body = { model: model.id, messages, max_tokens: budget, ...model.options };
      break;
    case "workers":
      path = "/ai/run";
      body = { model: model.id, input: { messages, max_tokens: budget, ...model.options } };
      break;
  }
  const headers = new Headers({
    authorization: `Bearer ${access.token}`,
    "content-type": "application/json",
    "cf-aig-gateway-id": access.gateway,
    "cf-aig-skip-cache": "true",
    "cf-aig-collect-log-payload": "false",
  });
  if (model.protocol === "messages") headers.set("anthropic-version", "2023-06-01");
  if (model.protocol !== "workers") headers.set("cf-aig-allowed-providers", model.provider);
  const response = await fetcher(cloudflareUrl(access.account, path), {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`Cloudflare inference failed (HTTP ${response.status}).`);
  const payload = object(await response.json());
  if (payload.success === false || payload.error) {
    throw new Error("Cloudflare returned an inference error.");
  }
  const data = "result" in payload ? object(payload.result) : payload;
  const usage = object(data.usage);
  const inputTokens = count(usage.input_tokens ?? usage.prompt_tokens);
  const outputTokens = count(usage.output_tokens ?? usage.completion_tokens);
  return {
    text: responseText(data, model.protocol),
    returnedModel: string(data.model),
    inputTokens,
    outputTokens,
    estimatedUsd: inputTokens === null || outputTokens === null
      ? null
      : (inputTokens * model.inputPrice + outputTokens * model.outputPrice) / 1_000_000,
  };
}
