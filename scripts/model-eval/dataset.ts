export type ClaimVerdict = "supported" | "unsupported" | "contradicted";

export interface EvalArticle {
  id: string;
  title: string;
  source: string | null;
  originalLanguage: string | null;
  text: string;
  textSha256: string;
  split: "pilot" | "development" | "holdout";
  requiredFacts: string[];
  claims: Array<{ text: string; verdict: ClaimVerdict; evidence?: string }>;
}

export interface EvalDataset {
  version: string;
  sampledAt: string;
  articles: EvalArticle[];
  recentSince?: string;
}

export function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export async function sha256(value: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export async function readDataset(value: unknown): Promise<EvalDataset> {
  const dataset = object(value);
  if (
    !nonempty(dataset.version) || !nonempty(dataset.sampledAt) ||
    !Array.isArray(dataset.articles) || dataset.articles.length === 0
  ) {
    throw new Error("Dataset must have a version, sampling date, and articles.");
  }
  const ids = new Set<string>();
  for (const entry of dataset.articles) {
    const article = object(entry);
    if (
      !nonempty(article.id) || ids.has(article.id) || !nonempty(article.title) ||
      !nonempty(article.text) ||
      !["pilot", "development", "holdout"].includes(String(article.split)) ||
      !(article.source === null || typeof article.source === "string") ||
      !(article.originalLanguage === null || typeof article.originalLanguage === "string") ||
      !Array.isArray(article.requiredFacts) || !article.requiredFacts.every(nonempty) ||
      !Array.isArray(article.claims) || !article.claims.every((entry) => {
        const claim = object(entry);
        return nonempty(claim.text) &&
          ["supported", "unsupported", "contradicted"].includes(String(claim.verdict)) &&
          (claim.verdict === "unsupported" || nonempty(claim.evidence));
      })
    ) {
      throw new Error("Dataset contains an invalid article, duplicate ID, or incomplete claim.");
    }
    if (await sha256(article.text) !== article.textSha256) {
      throw new Error(`Source hash does not match article ${article.id}.`);
    }
    ids.add(article.id);
  }
  return value as EvalDataset;
}

export interface CloudflareAccess {
  account: string;
  token: string;
}

export function cloudflareUrl(account: string, path: string): string {
  return `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}${path}`;
}

interface Candidate {
  id: string;
  source: string | null;
  lang_original: string | null;
  chars: number;
  archived: number;
  faithfulness_verdict: string | null;
}

export function selectSample(candidates: Candidate[], size: number): string[] {
  const priorities: Array<(row: Candidate) => boolean> = [
    (row) => row.chars <= 2_000,
    (row) => row.chars >= 12_000,
    (row) => row.lang_original !== "en",
    (row) => row.lang_original === "en",
    (row) => row.archived === 1 || ["weak", "fail"].includes(row.faithfulness_verdict ?? ""),
  ];
  const picked = new Set<string>();
  const sources = new Map<string | null, number>();
  for (let index = 0; index < size; index++) {
    const remaining = candidates.filter((row) => !picked.has(row.id));
    if (remaining.length === 0) break;
    const preferred = remaining.filter(priorities[index % priorities.length]);
    const next = (preferred.length ? preferred : remaining).reduce((best, row) =>
      (sources.get(row.source) ?? 0) < (sources.get(best.source) ?? 0) ? row : best
    );
    picked.add(next.id);
    sources.set(next.source, (sources.get(next.source) ?? 0) + 1);
  }
  return [...picked];
}

export async function sampleD1(
  access: CloudflareAccess,
  database: string,
  size: number,
  fetcher = fetch,
  recent?: { since: string; excludedIds: ReadonlySet<string> },
): Promise<EvalDataset> {
  const url = cloudflareUrl(access.account, `/d1/database/${encodeURIComponent(database)}/query`);
  async function query<T>(sql: string, params: string[]): Promise<T[]> {
    const response = await fetcher(url, {
      method: "POST",
      headers: { authorization: `Bearer ${access.token}`, "content-type": "application/json" },
      body: JSON.stringify({ sql, params }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`D1 query failed (HTTP ${response.status}).`);
    const payload = object(await response.json());
    const result = object(list(payload.result)[0]);
    if (payload.success !== true || result.success !== true || !Array.isArray(result.results)) {
      throw new Error("D1 returned an invalid query result.");
    }
    return result.results as T[];
  }

  const candidates = await query<Candidate>(
    `SELECT id, source, lang_original, length(full_text) AS chars, archived, faithfulness_verdict
     FROM articles WHERE length(trim(full_text)) >= 300${
      recent ? " AND status = 'ready' AND archived = 0 AND added_at >= ?" : ""
    } ORDER BY added_at DESC, id LIMIT 4000`,
    recent ? [recent.since] : [],
  );
  const ids = selectSample(candidates.filter((row) => !recent?.excludedIds.has(row.id)), size);
  if (!ids.length) throw new Error("D1 returned no articles with usable stored text.");
  if (recent && ids.length !== size) {
    throw new Error(
      `Only ${ids.length} eligible recent articles. Choose a smaller sample or wider window.`,
    );
  }
  const rows = await query<{
    id: string;
    title: string;
    source: string | null;
    lang_original: string | null;
    full_text: string;
  }>(
    `SELECT id, title, source, lang_original, full_text FROM articles
     WHERE length(trim(full_text)) >= 300 AND id IN (${ids.map(() => "?").join(", ")})${
      recent ? " AND status = 'ready' AND archived = 0 AND added_at >= ?" : ""
    }`,
    recent ? [...ids, recent.since] : ids,
  );
  const byId = new Map(rows.map((row) => [row.id, row]));
  const articles: EvalArticle[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) throw new Error(`Selected article ${id} changed before its text could be read.`);
    articles.push({
      id,
      title: row.title,
      source: row.source,
      originalLanguage: row.lang_original,
      text: row.full_text,
      textSha256: await sha256(row.full_text),
      split: size <= 5 ? "pilot" : "development",
      requiredFacts: [],
      claims: [],
    });
  }
  const sampledAt = new Date().toISOString();
  const fingerprint = await sha256(
    articles.map(({ id, textSha256 }) => `${id}:${textSha256}`).join("\n"),
  );
  return {
    version: `d1-${sampledAt.slice(0, 10)}-${fingerprint.slice(0, 12)}`,
    sampledAt,
    articles,
    ...(recent ? { recentSince: recent.since } : {}),
  };
}
