import "../env.d.ts";
import type { Candidate, SourceConfig } from "./agent-types.ts";
import { SOURCES } from "./sources.ts";
import { fetchRssCandidates } from "./feed-parser.ts";
import { buildConfiguredCandidatePool } from "./agent-pool.ts";
import { savePickedCandidate } from "./save-pick.ts";
import { SUMMARIZE_CALL_TIMEOUT_MS, withTimeout } from "../pipeline/summarize.ts";
import { SECURITY_ALERT_TAG } from "../articles/db.ts";

// sources.json id of The Hacker News (thehackernews.com). Not to be confused
// with "hn", which is Hacker News (news.ycombinator.com). A fork that removes
// this source simply has no security stream.
export const SECURITY_SOURCE_ID = "thehackernews";

const CLEF_FLASH_MODEL = "@cf/cloudflare/clef-flash";
const CLASSIFY_BATCH_SIZE = 20;

// Combined probability of the finding categories needed to accept an article.
// Set from 50 hand-labelled feed items classified twice in different order:
// the highest unwanted score was 0.50, the lowest wanted one 0.56.
export const SECURITY_FINDING_THRESHOLD = 0.55;

const FINDING_CATEGORIES = ["vulnerability", "attack", "threat_research"] as const;

const CATEGORY_CRITERIA: Record<string, string> = {
  vulnerability:
    "A specific newly disclosed, patched or exploited software or hardware flaw, such as a CVE or zero-day.",
  attack:
    "A specific recent breach, hack, credential theft, malware campaign, phishing operation or supply chain attack.",
  threat_research:
    "A specific new technical finding about malware, an attack technique or a threat actor's operations.",
  digest: "A recap, weekly roundup or list of many unrelated stories.",
  promo_or_advice:
    "A vendor promotion, sponsored post, webinar, how-to guide, best practices or opinion piece.",
  legal_or_policy: "Arrests, indictments, court cases, sanctions, regulation or policy.",
  product_news: "A product launch, new feature, company or AI model announcement.",
  other: "None of the other categories clearly fits.",
};

export interface SecurityClassificationPayload {
  state: string;
  questions: Record<string, unknown>;
  keys: { decision: string; id: string }[];
}

export function buildSecurityClassificationPayload(
  candidates: Candidate[],
): SecurityClassificationPayload {
  const questions: Record<string, unknown> = {};
  const keys = candidates.map((candidate, index) => {
    const decision = `article_${index + 1}`;
    questions[decision] = {
      type: "choice",
      instructions:
        `What is the main subject of the article with id ${decision}? Judge only its title and snippet.`,
      criteria: CATEGORY_CRITERIA,
    };
    return { decision, id: candidate.id };
  });
  const state = JSON.stringify({
    articles: candidates.map(({ title, snippet }, index) => ({
      id: `article_${index + 1}`,
      title,
      snippet,
    })),
  });
  return { state, questions, keys };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function isProbability(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

// Returns the ids accepted as security findings. An article with a missing or
// malformed answer is left out: it stays unsaved, so the next run sees it again.
export function parseSecurityClassification(
  raw: unknown,
  keys: SecurityClassificationPayload["keys"],
): string[] {
  const envelope = asRecord(raw);
  const answers = asRecord(envelope.answers ?? asRecord(envelope.result).answers);
  return keys.filter(({ decision }) => {
    const answer = asRecord(answers[decision]);
    if (typeof answer.choice !== "string" || !(answer.choice in CATEGORY_CRITERIA)) return false;
    const probabilities = asRecord(answer.probabilities);
    const score = FINDING_CATEGORIES
      .map((category) => probabilities[category])
      .filter(isProbability)
      .reduce((sum, p) => sum + p, 0);
    return score >= SECURITY_FINDING_THRESHOLD;
  }).map(({ id }) => id);
}

async function selectSecurityFindings(env: Env, pool: Candidate[]): Promise<Candidate[]> {
  const accepted = new Set<string>();
  for (let offset = 0; offset < pool.length; offset += CLASSIFY_BATCH_SIZE) {
    const payload = buildSecurityClassificationPayload(
      pool.slice(offset, offset + CLASSIFY_BATCH_SIZE),
    );
    const raw = await withTimeout(
      env.AI.run(CLEF_FLASH_MODEL, {
        model: "clef-flash",
        state: payload.state,
        questions: payload.questions,
      }),
      SUMMARIZE_CALL_TIMEOUT_MS,
      "security classification timed out",
    );
    for (const id of parseSecurityClassification(raw, payload.keys)) accepted.add(id);
  }
  return pool.filter(({ id }) => accepted.has(id));
}

// Polls The Hacker News and queues fresh security findings for the Telegram
// security stream. Never throws. Nothing is saved when fetching or
// classification fails, so the next run retries the same articles.
export async function runSecurityFeedJob(
  env: Env,
  now: Date = new Date(),
  sources: readonly SourceConfig[] = SOURCES,
): Promise<void> {
  const source = sources.find(({ id }) => id === SECURITY_SOURCE_ID);
  if (!source) return;
  try {
    const candidates = await fetchRssCandidates(source);
    const { pool } = await buildConfiguredCandidatePool(env, candidates, now);
    const findings = pool.length > 0 ? await selectSecurityFindings(env, pool) : [];

    // Oldest first: the publish queue is ordered by added_at, so posts keep
    // the order in which the news came out.
    let saved = 0;
    for (const finding of findings.toReversed()) {
      if (await savePickedCandidate(env, finding, [SECURITY_ALERT_TAG])) saved += 1;
    }
    console.log(JSON.stringify({
      event: "security_feed",
      fetched: candidates.length,
      pool: pool.length,
      findings: findings.length,
      saved,
    }));
  } catch (err) {
    console.warn(JSON.stringify({ event: "security_feed_failed", error: String(err) }));
  }
}
