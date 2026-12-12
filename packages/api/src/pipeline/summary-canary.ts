import "../env.d.ts";
import type { SummaryJson } from "@clipfeed/shared/types";
import {
  buildSystemPrompt,
  buildUserMessage,
  correctiveValidationMessage,
  deriveSummarySpec,
  MAX_TRUNCATION_RETRY_TOKENS,
  parseSummaryJsonWithDiagnostics,
  TRUNCATION_RETRY_MULTIPLIER,
  validateSummary,
  withTimeout,
} from "./summarize.ts";

const LUNA = "openai/gpt-6-luna";
const HAIKU = "anthropic/claude-haiku-5.5";
const ROUTE_DEADLINE_MS = 60_000;

export function summaryCanaryGateway(
  settings: Pick<
    Env,
    "SUMMARY_CANARY_PERCENT" | "SUMMARY_CANARY_GATEWAY_ID" | "SUMMARY_CANARY_UNTIL"
  >,
  input: { id: string; addedVia: string; processingAttempt?: number },
  now = new Date(),
): string | null {
  const gateway = settings.SUMMARY_CANARY_GATEWAY_ID?.trim();
  const percent = Number(settings.SUMMARY_CANARY_PERCENT ?? "0");
  const until = Date.parse(settings.SUMMARY_CANARY_UNTIL ?? "");
  if (
    !gateway || !Number.isInteger(percent) || percent < 1 || percent > 10 ||
    !Number.isFinite(until) || now.getTime() >= until ||
    input.addedVia !== "agent" || input.processingAttempt !== 1
  ) return null;

  let bucket = 2166136261;
  for (let i = 0; i < input.id.length; i++) {
    bucket = Math.imul(bucket ^ input.id.charCodeAt(i), 16777619);
  }
  return (bucket >>> 0) % 100 < percent ? gateway : null;
}

function record(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
}

function blocks(raw: unknown, type: string): string {
  return (Array.isArray(raw) ? raw : []).map(record)
    .filter((block) => block.type === type && typeof block.text === "string")
    .map((block) => block.text).join("");
}

function output(raw: unknown, model: string) {
  const data = record(raw);
  const usage = record(data.usage);
  const text = model === LUNA
    ? (Array.isArray(data.output) ? data.output : []).map(record)
      .filter((item) => item.type === "message")
      .map((item) => blocks(item.content, "output_text")).join("")
    : blocks(data.content, "text");
  return {
    text,
    truncated: data.stop_reason === "max_tokens" ||
      record(data.incomplete_details).reason === "max_output_tokens",
    usable: !data.error && (model !== LUNA || data.status === "completed"),
    inputTokens: typeof usage.input_tokens === "number" ? usage.input_tokens : null,
    outputTokens: typeof usage.output_tokens === "number" ? usage.output_tokens : null,
  };
}

// The caller already reserved the normal summary call. Save that slot for the
// first Haiku call, so fallback is available even if Luna spends the last extra slot.
export async function summarizeCanaryArticle(
  ai: Ai,
  gatewayId: string,
  article: { title: string; text: string; targetBodyChars: number },
  reserveAdditional: () => Promise<boolean>,
): Promise<{ summary: SummaryJson; runId: string; model: string } | null> {
  if (!await reserveAdditional()) return null;

  const runId = crypto.randomUUID();
  const spec = deriveSummarySpec(article.targetBodyChars, "strict");
  const system = buildSystemPrompt(spec);
  const user = buildUserMessage(article.title, article.text);

  async function runRoute(model: typeof LUNA | typeof HAIKU): Promise<SummaryJson | null> {
    const deadline = performance.now() + ROUTE_DEADLINE_MS;
    let message = user;
    let maxTokens = spec.maxTokens;
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (attempt > 1 && (performance.now() >= deadline || !await reserveAdditional())) break;
      const started = performance.now();
      const remaining = deadline - started;
      if (remaining <= 0) break;
      const role = model === LUNA ? "primary" : "fallback";
      const request = model === LUNA
        ? {
          input: [{ role: "system", content: system }, { role: "user", content: message }],
          max_output_tokens: maxTokens,
          reasoning: { effort: "low" },
          store: false,
        }
        : { system, messages: [{ role: "user", content: message }], max_tokens: maxTokens };
      let reply: ReturnType<typeof output>;
      try {
        const raw = await withTimeout(
          ai.run(model, request, {
            gateway: {
              id: gatewayId,
              skipCache: true,
              collectLog: false,
              metadata: { trial: "clipfeed-summary-canary", run: runId, role, attempt },
            },
          }),
          remaining,
          "Summary canary timed out.",
        );
        reply = output(raw, model);
      } catch (error) {
        console.warn(JSON.stringify({
          event: "summary_canary_attempt",
          runId,
          model,
          role,
          attempt,
          outcome: error instanceof Error && error.message === "Summary canary timed out."
            ? "timeout"
            : "request_error",
          elapsedMs: Math.round(performance.now() - started),
        }));
        break;
      }
      const parsed = parseSummaryJsonWithDiagnostics(reply.text);
      const validated = validateSummary(parsed.value, spec, parsed.diagnostics);
      const accepted = reply.usable && !reply.truncated && validated.ok;
      console.log(JSON.stringify({
        event: "summary_canary_attempt",
        runId,
        model,
        role,
        attempt,
        outcome: accepted
          ? "valid"
          : reply.truncated
          ? "truncated"
          : reply.usable
          ? "invalid"
          : "request_error",
        elapsedMs: Math.round(performance.now() - started),
        inputTokens: reply.inputTokens,
        outputTokens: reply.outputTokens,
      }));
      if (accepted) return validated.value;
      if (reply.truncated) {
        maxTokens = Math.min(
          MAX_TRUNCATION_RETRY_TOKENS,
          Math.round(maxTokens * TRUNCATION_RETRY_MULTIPLIER),
        );
      } else if (reply.usable && !validated.ok) {
        message = correctiveValidationMessage(user, validated.violations, spec);
      } else {
        break;
      }
    }
    return null;
  }

  const primary = await runRoute(LUNA);
  if (primary) return { summary: primary, runId, model: LUNA };
  const fallback = await runRoute(HAIKU);
  if (!fallback) throw new Error("workers ai error: Luna canary and Haiku fallback failed");
  return { summary: fallback, runId, model: HAIKU };
}
