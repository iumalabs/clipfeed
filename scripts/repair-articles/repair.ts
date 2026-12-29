import { normalizeTags } from "../../packages/api/src/lib/tags.ts";

// Columns a resummarize can change, plus the ones needed to select and guard a row.
export const BACKUP_COLUMNS = [
  "full_text",
  "title",
  "author",
  "lang_original",
  "summary_ru",
  "summary_en",
  "summary_json",
  "summary_model",
  "tags",
  "status",
  "archived",
  "error",
  "fail_class",
  "heal_attempts",
  "en_generated_at",
  "published_at",
  "published_at_checked_at",
  "processing_started_at",
  "faithfulness_verdict",
  "faithfulness_json",
  "faithfulness_checked_at",
  "faithfulness_enforced_at",
] as const;

export type BackupRow =
  & { id: string; added_via: string; telegram_published_at: string | null }
  & Record<typeof BACKUP_COLUMNS[number], string | number | null>;

export interface Statement {
  sql: string;
  params: string[];
}

// Linux limits one command-line argument to 128 KiB, and a UTF-16 unit takes up to 3 bytes in UTF-8.
export const MAX_PARAM_CHARS = 40_000;

// Each parameter is passed to the cf CLI as its own argument. A value too long for one argument is
// split and joined again in the SQL. Every "?" in the SQL must be a placeholder.
export function splitLongParams({ sql, params }: Statement): Statement {
  const split: string[] = [];
  let index = 0;
  const joined = sql.replaceAll("?", () => {
    const value = params[index++];
    const parts: string[] = [];
    let start = 0;
    do {
      let end = start + MAX_PARAM_CHARS;
      // Half of a surrogate pair cannot be encoded, so a pair stays in one part.
      if (/[\uD800-\uDBFF]/.test(value.charAt(end - 1))) end--;
      parts.push(value.slice(start, end));
      start = end;
    } while (start < value.length);
    split.push(...parts);
    return parts.length === 1 ? "?" : `(${parts.map(() => "?").join(" || ")})`;
  });
  return { sql: joined, params: split };
}

export type Damage = "incomplete" | "foreign-text";

export interface Comparison {
  // Share of the new text that the stored text lacks.
  missing: number;
  // Share of the stored text that the new text lacks.
  foreign: number;
  damage: Damage | null;
}

const SHINGLE_WORDS = 8;
// Lost subtitles, captions and author bios, or a small edit on the live page, stay below this.
const DAMAGE_SHARE = 0.2;

function shingles(text: string): Set<string> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const result = new Set<string>();
  for (let i = 0; i < Math.max(1, words.length - SHINGLE_WORDS + 1); i++) {
    result.add(words.slice(i, i + SHINGLE_WORDS).join(" "));
  }
  return result;
}

function shareAbsent(from: Set<string>, other: Set<string>): number {
  let absent = 0;
  for (const item of from) if (!other.has(item)) absent++;
  return absent / from.size;
}

export function compareTexts(stored: string, fresh: string): Comparison {
  const before = shingles(stored);
  const after = shingles(fresh);
  const missing = shareAbsent(after, before);
  const foreign = shareAbsent(before, after);
  const damage = missing >= DAMAGE_SHARE
    ? "incomplete"
    : foreign >= DAMAGE_SHARE
    ? "foreign-text"
    : null;
  return { missing, foreign, damage };
}

// An agent row stores [source id, ...model tags], and a resummarize only adds tags. Dropping the
// old model tags keeps the ones derived from the wrong text from surviving next to the new ones.
export function tagsWithoutOldModelTags(row: BackupRow): string[] {
  const tags: string[] = JSON.parse(String(row.tags ?? "[]"));
  if (row.added_via !== "agent") return tags;
  const summary = JSON.parse(String(row.summary_json ?? "{}")) as { tags?: string[] };
  const modelTags = new Set(normalizeTags(summary.tags ?? []));
  return tags.filter((tag, index) => index === 0 || !modelTags.has(tag));
}

export function replaceTextStatement(row: BackupRow, freshText: string): Statement {
  return {
    sql: "UPDATE articles SET full_text = ?, tags = ? " +
      "WHERE id = ? AND status = 'ready' AND archived = 0 " +
      "AND telegram_published_at IS NOT NULL AND full_text = ? RETURNING id",
    params: [
      freshText,
      JSON.stringify(tagsWithoutOldModelTags(row)),
      row.id,
      String(row.full_text),
    ],
  };
}

// The D1 API takes string parameters only, so nulls go into the SQL itself.
export function restoreStatement(row: BackupRow): Statement {
  const params: string[] = [];
  const sets = BACKUP_COLUMNS.map((column) => {
    const value = row[column];
    if (value === null || value === undefined) return `${column} = NULL`;
    params.push(String(value));
    return `${column} = ?`;
  });
  return {
    sql: `UPDATE articles SET ${sets.join(", ")} WHERE id = ? AND status = 'failed' RETURNING id`,
    params: [...params, row.id],
  };
}

export type Outcome = "done" | "failed" | "waiting";

export function outcomeOf(
  backup: Pick<BackupRow, "summary_json">,
  current: { status: string; summary_json: string | null },
): Outcome {
  if (current.status === "failed") return "failed";
  return current.status === "ready" && current.summary_json !== backup.summary_json
    ? "done"
    : "waiting";
}

export function batchSize(
  budget: { limit: number; used: number; reserve: number; waiting: number },
  requested: number,
): number {
  const spare = budget.limit - budget.used - budget.reserve - budget.waiting;
  return Math.max(0, Math.min(requested, spare));
}
