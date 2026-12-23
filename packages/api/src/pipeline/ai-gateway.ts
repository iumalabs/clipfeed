import "../env.d.ts";
import { normalizeAiChatResponse } from "./ai-response.ts";

export const DEFAULT_AI_GATEWAY_ID = "default";
export const DEFAULT_HAIKU_MODEL = "anthropic/claude-haiku-4.5";
export const LUNA_MODEL = "openai/gpt-6-luna";
export const SCOUT_MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";

type Metadata = Record<string, string | number | boolean>;

export function runGatewayModel(
  ai: Ai,
  gatewayId: string | undefined,
  role: string,
  model: string,
  input: unknown,
  metadata?: Metadata,
): Promise<unknown> {
  return ai.run(model, input, {
    gateway: {
      id: gatewayId?.trim() || DEFAULT_AI_GATEWAY_ID,
      collectLog: false,
      skipCache: true,
      metadata: { ...metadata, app: "clipfeed", route: role },
    },
  });
}

export function resolveChatModel(configured: string | undefined): string {
  const model = configured?.trim();
  if (!model || model === "claude-haiku-4-5-20251001") return DEFAULT_HAIKU_MODEL;
  return model;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function blocks(value: unknown, type: string): string {
  return (Array.isArray(value) ? value : []).map(record)
    .filter((block) => block.type === type && typeof block.text === "string")
    .map((block) => block.text).join("");
}

export async function requestGatewayText(
  env: Pick<Env, "AI" | "CF_AI_GATEWAY_ID">,
  role: string,
  model: string,
  system: string,
  user: string,
  maxTokens: number,
  metadata?: Metadata,
  schema?: Record<string, unknown>,
) {
  const messages = [{ role: "system", content: system }, { role: "user", content: user }];
  const responses = model.startsWith("openai/");
  const anthropic = model.startsWith("anthropic/");
  const input = responses
    ? {
      input: messages,
      max_output_tokens: maxTokens,
      reasoning: { effort: "low" },
      store: false,
      ...(schema
        ? { text: { format: { type: "json_schema", name: "summary", strict: true, schema } } }
        : {}),
    }
    : anthropic
    ? {
      system,
      messages: messages.slice(1),
      max_tokens: maxTokens,
    }
    : { messages, max_tokens: maxTokens };
  const result = await runGatewayModel(env.AI, env.CF_AI_GATEWAY_ID, role, model, input, metadata);
  return parseTextReply(result, responses ? "responses" : anthropic ? "messages" : "chat");
}

export async function requestScoutText(
  ai: Ai,
  system: string,
  user: string,
  maxTokens: number,
  schema?: Record<string, unknown>,
) {
  // Omitting the Gateway option uses Workers AI Standard Billing and its
  // daily neuron allowance, independently of the configured Gateway's mode.
  const result = await ai.run(SCOUT_MODEL, {
    messages: [{ role: "system", content: system }, { role: "user", content: user }],
    max_tokens: maxTokens,
    ...(schema ? { response_format: { type: "json_schema", json_schema: schema } } : {}),
  });
  return parseTextReply(result, "chat");
}

function parseTextReply(result: unknown, protocol: "responses" | "messages" | "chat") {
  const data = record(result);
  const usage = record(data.usage);
  const choice = record(Array.isArray(data.choices) ? data.choices[0] : null);
  const chat = protocol === "chat" ? normalizeAiChatResponse(result) : null;
  const text = protocol === "responses"
    ? (Array.isArray(data.output) ? data.output : []).map(record)
      .filter((item) => item.type === "message")
      .map((item) => blocks(item.content, "output_text")).join("")
    : protocol === "messages"
    ? blocks(data.content, "text")
    : chat?.text ?? JSON.stringify(chat?.parsed ?? {});
  const truncated = data.stop_reason === "max_tokens" ||
    record(data.incomplete_details).reason === "max_output_tokens" ||
    choice.finish_reason === "length";
  return {
    text,
    truncated,
    usable: !data.error && data.success !== false &&
      (protocol !== "responses" || data.status === "completed"),
    inputTokens: usage.input_tokens ?? usage.prompt_tokens ?? null,
    outputTokens: usage.output_tokens ?? usage.completion_tokens ?? null,
  };
}
