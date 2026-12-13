import "../env.d.ts";
import type { SummaryJson } from "@clipfeed/shared/types";
import {
  HAIKU_FALLBACK_MODEL,
  LUNA_MODEL,
  requestGatewayText,
  resolveChatModel,
} from "./ai-gateway.ts";
import { type SummaryBudget, SummaryBudgetExhausted } from "./cost-guard.ts";
import {
  buildEnglishSystemPrompt,
  buildEnglishUserMessage,
  buildSystemPrompt,
  buildUserMessage,
  correctiveValidationMessage,
  deriveSummarySpec,
  type EnglishFields,
  MAX_TRUNCATION_RETRY_TOKENS,
  parseEnglishJsonWithDiagnostics,
  parseSummaryBodyTargetChars,
  parseSummaryJsonWithDiagnostics,
  type PriorViolationsKind,
  SUMMARIZE_CALL_TIMEOUT_MS,
  type SummarySpec,
  TRUNCATION_ERROR_MESSAGE,
  TRUNCATION_RETRY_MULTIPLIER,
  validateEnglishFields,
  validateSummary,
  withTimeout,
} from "./summarize.ts";

const TIMEOUT = "Summary route timed out.";

type SummaryEnv =
  & Pick<Env, "AI" | "CF_AI_GATEWAY_ID">
  & Partial<Pick<Env, "SUMMARY_MODEL" | "SUMMARY_BODY_TARGET_CHARS">>;
type Article = {
  title: string;
  text: string;
  addedVia: string;
  priorViolations?: string;
  priorViolationsKind?: PriorViolationsKind;
};
type Validated<T> = { ok: true; value: T } | { ok: false; violations: string[] };

async function generateWithFallback<T>(
  env: SummaryEnv,
  budget: SummaryBudget,
  addedVia: string,
  route: string,
  spec: SummarySpec,
  system: string,
  user: string,
  validate: (text: string) => Validated<T>,
): Promise<{ summary: T; model: string; runId: string }> {
  const agent = addedVia === "agent";
  const primary = agent && await budget.reserve(2);
  if (!primary && !await budget.reserve(1)) throw new SummaryBudgetExhausted();

  // The second reservation belongs to fallback until the primary succeeds.
  // A primary retry must reserve a separate slot, and skipped fallback is refunded.
  let unusedFallback = primary;
  const runId = crypto.randomUUID();
  let reason = "workers ai error: summary request failed";

  async function releaseUnused() {
    await budget.release(1).catch(() =>
      console.warn(JSON.stringify({ event: "summary_budget_release_failed", runId }))
    );
  }

  async function runRoute(model: string, role: string): Promise<T | null> {
    const deadline = performance.now() + SUMMARIZE_CALL_TIMEOUT_MS;
    let message = user;
    let maxTokens = spec.maxTokens;
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (performance.now() >= deadline) break;
      if (attempt === 2 && !await budget.reserve(1)) break;
      // Reserving a retry may have consumed the rest of the deadline.
      const timeout = deadline - performance.now();
      if (attempt === 2 && timeout <= 0) {
        await releaseUnused();
        break;
      }
      const started = performance.now();
      const log = (outcome: string, tokens?: { inputTokens: unknown; outputTokens: unknown }) => {
        console.log(JSON.stringify({
          event: "summary_route_attempt",
          runId,
          model,
          route,
          role,
          attempt,
          outcome,
          elapsedMs: Math.round(performance.now() - started),
          ...tokens,
        }));
      };
      let reply: Awaited<ReturnType<typeof requestGatewayText>>;
      try {
        reply = await withTimeout(
          requestGatewayText(env, route, model, system, message, maxTokens, {
            run: runId,
            role,
            attempt,
          }),
          timeout,
          TIMEOUT,
        );
      } catch (error) {
        const timedOut = error instanceof Error && error.message === TIMEOUT;
        reason = timedOut
          ? `workers ai error: ${TIMEOUT}`
          : "workers ai error: summary request failed";
        log(timedOut ? "timeout" : "request_error");
        break;
      }
      const tokens = { inputTokens: reply.inputTokens, outputTokens: reply.outputTokens };
      if (reply.truncated) {
        reason = TRUNCATION_ERROR_MESSAGE;
        log("truncated", tokens);
        maxTokens = Math.min(
          MAX_TRUNCATION_RETRY_TOKENS,
          Math.round(maxTokens * TRUNCATION_RETRY_MULTIPLIER),
        );
        continue;
      }
      if (!reply.usable) {
        reason = "workers ai error: summary request failed";
        log("request_error", tokens);
        break;
      }
      const result = validate(reply.text);
      log(result.ok ? "valid" : "invalid", tokens);
      if (result.ok) return result.value;
      reason = `summary validation: ${result.violations.join("; ")}`;
      message = correctiveValidationMessage(user, result.violations, spec);
    }
    return null;
  }

  try {
    if (primary) {
      const summary = await runRoute(LUNA_MODEL, "primary");
      if (summary) return { summary, model: LUNA_MODEL, runId };
      unusedFallback = false;
    }
    const model = agent ? HAIKU_FALLBACK_MODEL : resolveChatModel(env.SUMMARY_MODEL);
    const summary = await runRoute(model, agent ? "fallback" : "configured");
    if (!summary) throw new Error(reason);
    return { summary, model, runId };
  } finally {
    if (unusedFallback) await releaseUnused();
  }
}

export function summarizeThroughGateway(
  env: SummaryEnv,
  article: Article,
  budget: SummaryBudget,
): Promise<{ summary: SummaryJson; model: string; runId: string }> {
  const spec = deriveSummarySpec(
    parseSummaryBodyTargetChars(env.SUMMARY_BODY_TARGET_CHARS),
    "strict",
  );
  return generateWithFallback(
    env,
    budget,
    article.addedVia,
    article.priorViolationsKind === "faithfulness" ? "summary-remediation" : "summary",
    spec,
    buildSystemPrompt(spec),
    buildUserMessage(
      article.title,
      article.text,
      article.priorViolations,
      article.priorViolationsKind,
    ),
    (raw) => {
      const parsed = parseSummaryJsonWithDiagnostics(raw);
      return validateSummary(parsed.value, spec, parsed.diagnostics);
    },
  );
}

export function translateThroughGateway(
  env: SummaryEnv,
  article: Article,
  budget: SummaryBudget,
): Promise<{ summary: EnglishFields; model: string; runId: string }> {
  const spec = deriveSummarySpec(
    parseSummaryBodyTargetChars(env.SUMMARY_BODY_TARGET_CHARS),
    "strict",
  );
  return generateWithFallback(
    env,
    budget,
    article.addedVia,
    "translation",
    spec,
    buildEnglishSystemPrompt(spec),
    buildEnglishUserMessage(article.title, article.text),
    (raw) => {
      const parsed = parseEnglishJsonWithDiagnostics(raw);
      return validateEnglishFields(parsed.value, spec, parsed.diagnostics);
    },
  );
}
