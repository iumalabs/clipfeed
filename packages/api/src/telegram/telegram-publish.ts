import "../env.d.ts";
import {
  getNextPublishCandidate,
  getPublishCandidateById,
  markStaleArticlesSkipped,
  markTelegramPublished,
  type PublishCandidate,
} from "../articles/db.ts";
import {
  readTelegramConfig,
  sendMessage,
  sendPhoto,
  type TelegramConfig,
} from "./telegram-client.ts";
import { buildPublishCaption, buildPublishPost, cardUrl } from "./telegram-post.ts";
import { extensionForContentType } from "../pipeline/images.ts";

// Task 47 Part B §4: Telegram's own limits for a sendPhoto upload — a photo
// exceeding either is rejected outright, so it's cheaper to check ourselves
// and fall back to the sendMessage+link-preview path than to let the API
// call fail. Byte size is also checked defensively even though our own
// ingest-time IMAGES_MAX_BYTES cap (5 MB, see ssrf.ts) already keeps every
// stored image well under this.
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
export const MAX_PHOTO_DIMENSION_SUM = 10000;
export const MAX_PHOTO_DIMENSION_RATIO = 20;

// Unknown dimensions (either null — no parser match at ingest time, an old
// row from before Task 46, or a format the parser doesn't cover) can't be
// checked at all, so they're treated as "not disqualified" here rather than
// blocking the photo path outright.
export function photoDimensionsWithinLimits(
  width: number | null,
  height: number | null,
): boolean {
  if (width === null || height === null) return true;
  if (width <= 0 || height <= 0) return false;
  if (width + height > MAX_PHOTO_DIMENSION_SUM) return false;
  return Math.max(width, height) / Math.min(width, height) <= MAX_PHOTO_DIMENSION_RATIO;
}

export interface PublishablePhoto {
  bytes: Uint8Array;
  filename: string;
  contentType: string;
}

// Task 47 Part B §3: never throws, never blocks a publish — any failure
// (no image, no IMAGES binding, dimension limits, R2 miss/error, oversized
// bytes, unrecognized content-type) simply means "no photo this time",
// falling back to the existing sendMessage+link-preview path unchanged.
async function loadPublishablePhoto(
  env: Env,
  candidate: PublishCandidate,
): Promise<PublishablePhoto | null> {
  if (!candidate.image_key || !env.IMAGES) return null;

  if (!photoDimensionsWithinLimits(candidate.image_width, candidate.image_height)) {
    console.warn(JSON.stringify({
      event: "telegram_publish_photo_skipped",
      reason: "dimension_limits",
      articleId: candidate.id,
      width: candidate.image_width,
      height: candidate.image_height,
    }));
    return null;
  }

  try {
    const object = await env.IMAGES.get(candidate.image_key);
    if (!object) return null;

    const contentType = object.httpMetadata?.contentType;
    const extension = contentType ? extensionForContentType(contentType) : null;
    if (!contentType || !extension) return null;

    const buffer = await object.arrayBuffer();
    if (buffer.byteLength > MAX_PHOTO_BYTES) {
      console.warn(JSON.stringify({
        event: "telegram_publish_photo_skipped",
        reason: "oversized",
        articleId: candidate.id,
        bytes: buffer.byteLength,
      }));
      return null;
    }

    return { bytes: new Uint8Array(buffer), filename: `article.${extension}`, contentType };
  } catch (err) {
    console.warn(JSON.stringify({
      event: "telegram_publish_photo_failed",
      articleId: candidate.id,
      error: err instanceof Error ? err.message : String(err),
    }));
    return null;
  }
}

// Task 37: publish ONLY today's articles. The drip used to draw from a
// rolling 48h window, which meant a quiet stretch let yesterday's leftovers
// crowd out today's picks before the reader ever saw them. Owner decision:
// freshness beats completeness — 20 posts/day is already more than enough
// for a full day's picks to fit inside "today", so there's no need for a
// wider window at all.
export function utcDayStartIso(nowMs: number): string {
  return `${new Date(nowMs).toISOString().slice(0, 10)}T00:00:00.000Z`;
}

// [vars] strings parsed defensively, same pattern as the rest of this
// codebase's hour-window/threshold configs (see search.ts's
// parseSearchMinScore) — a missing/invalid value falls back to the
// documented default with a warning, rather than disabling the feature the
// way scheduled.ts's parseHour does for AGENT_HOUR_UTC/DIGEST_HOUR_UTC.
// PUBLISH_ENABLED is the on/off switch; the window vars just bound WHEN a
// tick is allowed to publish.
export const DEFAULT_PUBLISH_START_HOUR_UTC = 4;
export const DEFAULT_PUBLISH_END_HOUR_UTC = 18;

function parseHourWithDefault(raw: string | undefined, fallback: number): number {
  const trimmed = (raw ?? "").trim();
  if (trimmed === "") return fallback;
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n < 0 || n > 23) {
    console.warn(JSON.stringify({ event: "publish_hour_invalid", raw: trimmed, fallback }));
    return fallback;
  }
  return n;
}

// Assumes start <= end (the documented defaults 4/18 do) — a fork that sets
// start > end gets an always-closed window rather than a wrapped-past-
// midnight one; not a supported configuration.
export function isWithinPublishWindow(
  currentHourUtc: number,
  startRaw: string | undefined,
  endRaw: string | undefined,
): boolean {
  const start = parseHourWithDefault(startRaw, DEFAULT_PUBLISH_START_HOUR_UTC);
  const end = parseHourWithDefault(endRaw, DEFAULT_PUBLISH_END_HOUR_UTC);
  return currentHourUtc >= start && currentHourUtc < end;
}

// Only the literal "false" disables — same convention as
// FAITHFULNESS_CHECK, so a typo'd or missing value fails open (drip stays
// on) rather than silently going dark.
export function isPublishEnabled(raw: string | undefined): boolean {
  return (raw ?? "true").trim().toLowerCase() !== "false";
}

// Task 37 §3: flood guard against the agent producing more than one batch in
// a day (see Task 36) — without a cap, a second batch's worth of picks would
// otherwise all drip out on top of the first. Same defensive-parse
// convention as the hour vars above. Only governs the drip queue (agent
// picks + anything else waiting its turn) — manually-added articles'
// immediate publish (see publishArticleNow) is deliberately exempt, see its
// own doc comment.
export const DEFAULT_PUBLISH_MAX_PER_DAY = 20;
// Security stream cap: separate from the general PUBLISH_MAX_PER_DAY counter
// so neither stream consumes the other's budget. 0 disables the stream.
export const DEFAULT_PUBLISH_SECURITY_MAX_PER_DAY = 15;

function parsePublishMaxPerDay(
  raw: string | undefined,
  fallback: number = DEFAULT_PUBLISH_MAX_PER_DAY,
  event: string = "publish_max_per_day_invalid",
  allowZero = false,
): number {
  const trimmed = (raw ?? "").trim();
  if (trimmed === "") return fallback;
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n < (allowZero ? 0 : 1)) {
    console.warn(JSON.stringify({ event, raw: trimmed, fallback }));
    return fallback;
  }
  return n;
}

function parsePublishSecurityMaxPerDay(raw: string | undefined): number {
  return parsePublishMaxPerDay(
    raw,
    DEFAULT_PUBLISH_SECURITY_MAX_PER_DAY,
    "publish_security_max_per_day_invalid",
    true,
  );
}

// Same 48h TTL convention as Task 36's agentrun:<date> marker — a day's
// counter naturally expires after two days rather than needing explicit
// cleanup, well after the cap could matter again.
const PUBLISH_COUNT_TTL_SECONDS = 48 * 60 * 60;

// Keyed off `nowMs` (the publish attempt's own time, not the real wall
// clock) so the cap is scoped to the correct UTC calendar day even under
// test with an injected time. The security stream uses a distinct key so its
// daily counter is completely independent of the general one.
function publishCountKey(nowMs: number, stream: PublishStream = "general"): string {
  const prefix = stream === "security" ? "published-security" : "published";
  return `${prefix}:${new Date(nowMs).toISOString().slice(0, 10)}`;
}

async function readPublishCountToday(
  cache: KVNamespace,
  nowMs: number,
  stream: PublishStream = "general",
): Promise<number> {
  const raw = await cache.get(publishCountKey(nowMs, stream));
  if (!raw) return 0;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

async function incrementPublishCount(
  cache: KVNamespace,
  nowMs: number,
  countBefore: number,
  stream: PublishStream = "general",
): Promise<void> {
  await cache.put(publishCountKey(nowMs, stream), String(countBefore + 1), {
    expirationTtl: PUBLISH_COUNT_TTL_SECONDS,
  });
}

export type PublishOutcome =
  | { kind: "published"; articleId: string }
  | { kind: "skipped-unfaithful"; articleId: string }
  | { kind: "empty" }
  | { kind: "cap-reached"; maxPerDay: number };

// The one shared "send this specific candidate" step — used by
// publishNextArticle (drip queue: looks up whichever candidate is oldest)
// and publishArticleNow (Task 66: immediate publish for a manually-added
// article that already knows its own id). Same cap/faithfulness/photo
// logic either way; only how the candidate is FOUND differs between the
// two callers. A faithfulness-'fail' candidate is never sent to Telegram —
// broadcasting a likely-inaccurate summary is worse than silence — but is
// still marked published so nothing retries the same skip forever. That
// skip never touches the daily cap: it never reaches Telegram, so it can't
// contribute to flooding the channel.
//
// stream="manual" (publishArticleNow's manual path) skips both the cap
// check and the counter increment entirely — a manually-added article is
// the owner explicitly choosing to post this one right now, not the drip
// queue's automated flow, so it neither waits on nor eats into either
// stream's daily budget for the rest of the day.
async function publishCandidate(
  env: Env,
  config: TelegramConfig,
  candidate: PublishCandidate,
  nowMs: number,
  stream: PublishStream | "manual" = "general",
): Promise<PublishOutcome> {
  const now = new Date(nowMs).toISOString();

  if (candidate.faithfulness_verdict === "fail") {
    console.warn(
      JSON.stringify({
        event: "telegram_publish_skip_unfaithful",
        articleId: candidate.id,
        stream,
      }),
    );
    await markTelegramPublished(env.DB, candidate.id, now);
    return { kind: "skipped-unfaithful", articleId: candidate.id };
  }

  let countToday = 0;
  if (stream !== "manual") {
    const maxPerDay = stream === "security"
      ? parsePublishSecurityMaxPerDay(env.PUBLISH_SECURITY_MAX_PER_DAY)
      : parsePublishMaxPerDay(env.PUBLISH_MAX_PER_DAY);
    countToday = await readPublishCountToday(env.CACHE, nowMs, stream);
    if (countToday >= maxPerDay) {
      console.warn(
        JSON.stringify({ event: "publish_cap_reached", maxPerDay, stream }),
      );
      return { kind: "cap-reached", maxPerDay };
    }
  }

  const postInput = {
    id: candidate.id,
    url: candidate.url,
    source: candidate.source,
    title_ru: candidate.title_ru,
    tldr_ru: candidate.tldr_ru,
    bullets_ru: candidate.bullets_ru,
  };

  // TELEGRAM_CHANNEL_ID (when set) is where posts go so the feature works
  // as a proper channel from day one; empty means "no channel yet", so
  // posts land in the owner's own DM instead — the same surface the old
  // digest used, so nothing regresses for an owner who hasn't created a
  // channel.
  const chatId = (env.TELEGRAM_CHANNEL_ID ?? "").trim() || config.ownerChatId;

  // Task 47 Part B: Telegram's own link-preview crawler never renders a
  // preview for this instance regardless of link_preview_options (see Task
  // 46/47's investigation — /a/:id and /img/:id are both reachable and
  // correctly tagged from outside, so the failure isn't ours to fix by
  // tuning parameters further). Uploading the image directly via sendPhoto
  // sidesteps the crawler entirely: Telegram never has to fetch anything
  // from us for the photo to appear. Deliberately NOT caught here: a send
  // failure must not mark this candidate published — leaving
  // telegram_published_at untouched means the next tick simply retries the
  // same (still-oldest) candidate, which is the correct self-healing
  // behavior for a transient Telegram/network error. Callers (runPublishJob,
  // the /publish command) decide how to surface the failure.
  const photo = await loadPublishablePhoto(env, candidate);
  if (photo) {
    const caption = buildPublishCaption(postInput, env.PUBLIC_BASE_URL);
    await sendPhoto(config.botToken, chatId, photo.bytes, photo.filename, photo.contentType, {
      caption,
      parseMode: "HTML",
    });
  } else {
    const text = buildPublishPost(postInput, env.PUBLIC_BASE_URL);
    // Kept as a best-effort fallback for the no-image/failed-load case —
    // harmless to still pin the preview even though it hasn't been observed
    // to actually render (see the doc comment above).
    const trimmedBase = env.PUBLIC_BASE_URL.trim();
    const linkPreviewOptions = trimmedBase
      ? {
        url: cardUrl(trimmedBase, candidate.id),
        preferLargeMedia: true,
        showAboveText: true,
      }
      : undefined;
    await sendMessage(config.botToken, chatId, text, { parseMode: "HTML", linkPreviewOptions });
  }

  await markTelegramPublished(env.DB, candidate.id, now);
  if (stream !== "manual") {
    await incrementPublishCount(env.CACHE, nowMs, countToday, stream);
  }
  return { kind: "published", articleId: candidate.id };
}

export type PublishStream = "general" | "security";

const SLOT_MINUTES = 15;

// The cron fires every 15 minutes and the streams take turns: general at :00
// and :30, security at :15 and :45. An empty turn stays silent rather than
// being given to the other stream, so posts never bunch up.
export function publishStreamForTick(nowMs: number): PublishStream {
  const slot = Math.floor(new Date(nowMs).getUTCMinutes() / SLOT_MINUTES);
  return slot % 2 === 0 ? "general" : "security";
}

// Whether polling The Hacker News can lead to a post right now. Outside the
// window articles are left in the feed on purpose: selection is limited to
// articles added today, so one saved in the evening would expire unsent.
export function isSecurityStreamActive(env: Env, nowMs: number): boolean {
  return readTelegramConfig(env) !== null && isPublishEnabled(env.PUBLISH_ENABLED) &&
    parsePublishSecurityMaxPerDay(env.PUBLISH_SECURITY_MAX_PER_DAY) > 0 &&
    isWithinPublishWindow(
      new Date(nowMs).getUTCHours(),
      env.PUBLISH_START_HOUR_UTC,
      env.PUBLISH_END_HOUR_UTC,
    );
}

// The drip queue's own "advance by one" step — looks up whichever ready,
// unpublished, today-added article is oldest in the requested stream, then
// delegates to publishCandidate above. Used by BOTH the cron job (one stream
// per tick, gated by window/enabled, see runPublishJob below) and the
// owner-only /publish command (which forces the general stream immediately,
// ignoring the window — but NOT the cap, see §4).
export async function publishNextArticle(
  env: Env,
  config: TelegramConfig,
  nowMs: number = Date.now(),
  stream: PublishStream = "general",
): Promise<PublishOutcome> {
  const since = utcDayStartIso(nowMs);
  const candidate = await getNextPublishCandidate(env.DB, since, stream);
  if (!candidate) return { kind: "empty" };
  return await publishCandidate(env, config, candidate, nowMs, stream);
}

// Task 66: publishes ONE specific article right now, for the "manually-added
// articles post to the channel immediately" feature (see pipeline.ts's
// runImmediatePublishStage) — deliberately NOT drawn from the drip queue's
// "oldest unpublished" query, since the caller already knows exactly which
// row just went ready. getPublishCandidateById's own WHERE guards (ready,
// non-archived, telegram_published_at IS NULL) make this naturally
// idempotent: a resummarize of an already-published article is a silent
// {kind: "empty"} here, never a duplicate post. Deliberately exempt from
// PUBLISH_MAX_PER_DAY and PUBLISH_SECURITY_MAX_PER_DAY (stream="manual"): the
// owner explicitly chose to save and post this one article right now, so it
// neither gets blocked by an already-exhausted drip cap nor eats into the
// budget either drip queue needs for the rest of the day.
export async function publishArticleNow(
  env: Env,
  config: TelegramConfig,
  articleId: string,
  nowMs: number = Date.now(),
): Promise<PublishOutcome> {
  const candidate = await getPublishCandidateById(env.DB, articleId);
  if (!candidate) return { kind: "empty" };
  return await publishCandidate(env, config, candidate, nowMs, "manual");
}

// Called by the 15-minute cron (see scheduled.ts, which passes the tick's own
// scheduledTimeMs rather than letting this read the wall clock itself —
// same explicit-time-injection convention as handleScheduled/
// sweepStalePending elsewhere in this codebase, so a test can drive the
// window check deterministically instead of monkey-patching Date). Silent
// no-op outside the publish window, when disabled, or when Telegram isn't
// configured at all; never throws (a publish failure is logged and
// swallowed so it can't take down the rest of the scheduled tick, same as
// the other cron jobs).
export async function runPublishJob(env: Env, nowMs: number = Date.now()): Promise<void> {
  const config = readTelegramConfig(env);
  if (!config) return;
  if (!isPublishEnabled(env.PUBLISH_ENABLED)) return;

  // Task 37 §2: sweep yesterday-and-older unpublished candidates out of the
  // queue on every enabled tick, regardless of the publish-hour window — this
  // is unrelated cleanup, not a publish attempt, so it shouldn't wait for the
  // window to open. Wrapped separately so a sweep failure can never prevent
  // the actual publish attempt below.
  try {
    const cutoff = utcDayStartIso(nowMs);
    const staleCount = await markStaleArticlesSkipped(env.DB, cutoff);
    if (staleCount > 0) {
      console.log(JSON.stringify({ event: "publish_skipped_stale", count: staleCount }));
    }
  } catch (err) {
    console.error(JSON.stringify({ event: "publish_stale_sweep_failed", error: String(err) }));
  }

  const currentHour = new Date(nowMs).getUTCHours();
  if (!isWithinPublishWindow(currentHour, env.PUBLISH_START_HOUR_UTC, env.PUBLISH_END_HOUR_UTC)) {
    return;
  }

  const stream = publishStreamForTick(nowMs);
  try {
    await publishNextArticle(env, config, nowMs, stream);
  } catch (err) {
    console.error(
      JSON.stringify({ event: "telegram_publish_job_failed", stream, error: String(err) }),
    );
  }
}
