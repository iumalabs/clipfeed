import type { CloudflareAccess } from "./dataset.ts";
import {
  evalInferenceHeaders as sharedEvalInferenceHeaders,
  requestCloudflareModel,
  requireUnifiedGateway as requireSharedUnifiedGateway,
} from "../../packages/eval/src/cloudflare.ts";
import type { ModelReply as SharedModelReply } from "../../packages/eval/src/types.ts";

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
  return await requireSharedUnifiedGateway(access, fetcher);
}

export function evalInferenceHeaders(access: GatewayAccess): Headers {
  return sharedEvalInferenceHeaders(access, { app: "clipfeed", route: "evaluation" });
}

export interface ModelReply {
  text: string;
  returnedModel: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  estimatedUsd: number | null;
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
  const reply: SharedModelReply = await requestCloudflareModel(
    access,
    {
      id: model.id,
      provider: model.provider,
      protocol: model.protocol,
      options: model.options,
    },
    system,
    user,
    budget,
    fetcher,
    { timeoutMs, metadata: { app: "clipfeed", route: "evaluation" } },
  );
  const inputTokens = reply.inputTokens ?? null;
  const outputTokens = reply.outputTokens ?? null;
  return {
    text: reply.text,
    returnedModel: reply.returnedModel ?? null,
    inputTokens,
    outputTokens,
    estimatedUsd: inputTokens === null || outputTokens === null
      ? null
      : (inputTokens * model.inputPrice + outputTokens * model.outputPrice) / 1_000_000,
  };
}
