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

export async function requireUnifiedGateway(
  access: GatewayAccess,
  fetcher = fetch,
): Promise<GatewayAccess> {
  const base = cloudflareUrl(
    access.account,
    `/ai-gateway/gateways/${encodeURIComponent(access.gateway)}`,
  );
  const headers = { authorization: `Bearer ${access.token}` };
  const [gatewayResponse, providersResponse] = await Promise.all(
    [base, `${base}/provider_configs?per_page=50`].map((url) =>
      fetcher(url, { headers, signal: AbortSignal.timeout(15_000) })
    ),
  );
  if (!gatewayResponse.ok || !providersResponse.ok) {
    throw new Error(
      "Cannot verify AI Gateway settings and stored keys with this Cloudflare token.",
    );
  }
  const gateway = object(object(await gatewayResponse.json()).result);
  const providers = object(await providersResponse.json()).result;
  if (
    gateway.authentication !== true || gateway.byok_only !== false ||
    gateway.workers_ai_billing_mode !== "unified" || !Array.isArray(providers) ||
    providers.length !== 0
  ) {
    throw new Error("Evaluation requires an authenticated Unified Billing Gateway without BYOK.");
  }
  return access;
}

export function evalInferenceHeaders(access: GatewayAccess): Headers {
  return new Headers({
    authorization: `Bearer ${access.token}`,
    "content-type": "application/json",
    "cf-aig-gateway-id": access.gateway,
    "cf-aig-skip-cache": "true",
    "cf-aig-collect-log-payload": "false",
    "cf-aig-metadata": JSON.stringify({ app: "clipfeed", route: "evaluation" }),
  });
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

function cloudflareErrorCode(value: unknown): string | null {
  const payload = object(value);
  const errors = list(payload.errors).map(object);
  const candidates = [...errors, object(payload.error)];
  for (const error of candidates) {
    const code = error.code;
    if (typeof code === "number" && Number.isSafeInteger(code) && code >= 0) {
      return String(code);
    }
    if (typeof code === "string" && /^\d{3,6}$/.test(code)) return code;
  }
  return null;
}

function cloudflareErrorReason(value: unknown, code: string | null): string | null {
  const payload = object(value);
  const errors = list(payload.errors).map(object);
  const candidates = [...errors, object(payload.error)];
  const knownReasons = new Set([
    "insufficient_balance",
    "unified_billing_disabled",
    "provider_payment_error",
    "provider_credentials_required",
    "provider_unavailable",
  ]);
  for (const error of candidates) {
    const extra = object(error.extra);
    if (typeof extra.reason === "string" && knownReasons.has(extra.reason)) return extra.reason;
  }
  const messages = [
    ...errors.map((error) => error.message),
    object(payload.error).message,
    payload.message,
  ].filter((message): message is string => typeof message === "string").map((message) =>
    message.toLowerCase()
  );
  if (
    messages.some((message) =>
      /insufficient.{0,40}balance|balance.{0,40}insufficient/.test(message)
    )
  ) {
    return "insufficient_balance";
  }
  if (messages.some((message) => /unified billing is not enabled/.test(message))) {
    return "unified_billing_disabled";
  }
  if (
    messages.some((message) =>
      /payment error from model using byok|provider rejected.{0,30}payment/.test(message)
    )
  ) {
    return "provider_payment_error";
  }
  if (
    messages.some((message) =>
      /provider credentials?.{0,30}required|api key.{0,30}required/.test(message)
    )
  ) {
    return "provider_credentials_required";
  }
  if (messages.some((message) => /unified billing.{0,40}unavailable/.test(message))) {
    return "provider_unavailable";
  }
  if (code === "2052") return "insufficient_balance";
  if (code === "2021") return "payment_error";
  return null;
}

async function inferenceFailure(response: Response): Promise<Error> {
  let payload: unknown;
  try {
    payload = await response.clone().json();
  } catch {
    payload = null;
  }
  const code = cloudflareErrorCode(payload);
  const reason = cloudflareErrorReason(payload, code);
  return new Error(
    `Cloudflare inference failed (HTTP ${response.status}${code ? `, code ${code}` : ""}${
      reason ? `, reason ${reason}` : ""
    }).`,
  );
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
  timeoutMs = 120_000,
): Promise<ModelReply> {
  const messages = [{ role: "system", content: system }, { role: "user", content: user }];
  let path: string;
  let body: Record<string, unknown>;
  switch (model.protocol) {
    case "messages":
      path = "/ai/v1/messages";
      body = {
        model: model.id,
        system,
        messages: messages.slice(1),
        max_tokens: budget,
        ...model.options,
      };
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
  const headers = evalInferenceHeaders(access);
  if (model.protocol === "messages") headers.set("anthropic-version", "2023-06-01");
  if (model.protocol !== "workers") headers.set("cf-aig-allowed-providers", model.provider);
  const response = await fetcher(cloudflareUrl(access.account, path), {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw await inferenceFailure(response);
  const payload = object(await response.json());
  if (payload.success === false || payload.error) {
    const code = cloudflareErrorCode(payload);
    const reason = cloudflareErrorReason(payload, code);
    throw new Error(
      `Cloudflare returned an inference error${code ? ` (code ${code}` : ""}${
        reason ? `${code ? ", " : " ("}reason ${reason}` : ""
      }${code || reason ? ")" : ""}.`,
    );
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
