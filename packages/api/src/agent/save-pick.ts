import "../env.d.ts";
import type { Candidate } from "./agent-types.ts";
import { findArticleIdByUrl, insertPendingArticle } from "../articles/db.ts";
import { sourceFromUrl } from "../articles/validation.ts";
import { enqueueArticleJob } from "../pipeline/queue.ts";
import { normalizePublishedAt } from "../pipeline/publishedDate.ts";

// Saves one selected candidate and queues it for processing. Returns false
// when its URL is already saved.
export async function savePickedCandidate(
  env: Env,
  pick: Candidate,
  extraTags: readonly string[] = [],
): Promise<boolean> {
  // Idempotency backstop: buildCandidatePool already excludes URLs that
  // exist in D1 as of the pool query, but re-check right before insert in
  // case of same-run duplicates (two picks canonicalizing to one URL
  // slipping past dedupe) — cheap, and guarantees no double-insert.
  if (await findArticleIdByUrl(env.DB, pick.url)) return false;

  const id = crypto.randomUUID();
  // Task 62: an RSS candidate's own publishedAt — for Hacker News
  // specifically this is when the story was POSTED TO HN, not when the
  // linked article itself was published, so it's a fallback baseline
  // only. The pipeline's own extraction stage (extract.ts) gets a second,
  // more authoritative look at the actual page's metadata once this
  // article is processed, and overwrites this value when it finds one
  // (see PipelineSuccessUpdate.publishedAt / markArticleReady).
  await insertPendingArticle(env.DB, {
    id,
    url: pick.url,
    title: pick.title,
    source: sourceFromUrl(pick.url),
    tags: [pick.sourceId, ...extraTags],
    added_via: "agent",
    added_at: new Date().toISOString(),
    published_at: normalizePublishedAt(pick.publishedAt) ?? undefined,
  });

  // The pipeline's own daily-budget check handles exhaustion mid-run: once
  // the budget runs out, remaining picks land as 'failed: daily-limit',
  // same as any other over-budget save (see pipeline.ts). No ExecutionContext
  // is threaded through here — callers already run inside a waitUntil()'d
  // task, so when JOBS isn't configured, enqueueArticleJob's fallback just
  // awaits the pipeline inline; when JOBS *is* configured (the intended
  // path), each pick is a fast enqueue.
  await enqueueArticleJob(env, undefined, { kind: "process", articleId: id });
  return true;
}
