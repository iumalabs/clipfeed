import { assert, assertEquals } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import {
  type BackupRow,
  batchSize,
  compareTexts,
  MAX_PARAM_CHARS,
  outcomeOf,
  replaceTextStatement,
  restoreStatement,
  splitLongParams,
  type Statement,
  tagsWithoutOldModelTags,
} from "./repair.ts";

const words = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${prefix}${i}`).join(" ");

// Runs the statements on real SQLite with the real migrations, so quoting, guards and column
// names are checked too.
function openDatabase(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  const directory = new URL("../../migrations/", import.meta.url);
  const files = Array.from(Deno.readDirSync(directory), (entry) => entry.name).sort();
  for (const file of files) db.exec(Deno.readTextFileSync(new URL(file, directory)));
  db.prepare(
    `INSERT INTO articles (id, url, title, source, added_at, added_via, full_text, summary_ru,
       summary_json, tags, status, telegram_published_at)
     VALUES ('a1', 'https://example.com/a1', 'It''s a title', 'example.com', '2026-12-01', 'agent',
       'stored text', 'summary', '{"tags":["AI","ads"]}', '["example","ai","ads"]', 'ready',
       '2026-12-01')`,
  ).run();
  return db;
}

const readRow = (db: DatabaseSync) =>
  ({ ...db.prepare("SELECT * FROM articles WHERE id = 'a1'").get() }) as unknown as BackupRow;
const run = (db: DatabaseSync, { sql, params }: Statement) => db.prepare(sql).all(...params);

Deno.test("compareTexts: a stored text without the start of the article is incomplete", () => {
  const body = words("body", 100);
  const result = compareTexts(body, `${words("intro", 60)} ${body}`);
  assertEquals(result.damage, "incomplete");
  assertEquals(result.foreign, 0);
});

Deno.test("compareTexts: a stored text with a sponsor block has foreign text", () => {
  const body = words("body", 100);
  assertEquals(compareTexts(`${body} ${words("sponsor", 60)}`, body).damage, "foreign-text");
});

Deno.test("compareTexts: a lost caption or different whitespace and case is not damage", () => {
  const body = words("body", 200);
  assertEquals(compareTexts(`${words("caption", 10)} ${body}`, body).damage, null);
  assertEquals(compareTexts(body, body.toUpperCase().replaceAll(" ", "\n\n")).damage, null);
});

Deno.test("tagsWithoutOldModelTags: keeps the source tag and tags the model did not write", () => {
  const row = {
    added_via: "agent",
    tags: '["ai","ads","mine"]',
    summary_json: '{"tags":["AI","ads"]}',
  } as BackupRow;
  assertEquals(tagsWithoutOldModelTags(row), ["ai", "mine"]);
  assertEquals(tagsWithoutOldModelTags({ ...row, added_via: "manual" }), ["ai", "ads", "mine"]);
});

Deno.test("replaceTextStatement: replaces the text once and keeps the article visible", () => {
  const db = openDatabase();
  const statement = replaceTextStatement(readRow(db), "fresh text");
  assertEquals(run(db, statement).length, 1);
  const row = readRow(db);
  assertEquals([row.full_text, row.tags, row.status], ["fresh text", '["example"]', "ready"]);
  assertEquals(run(db, statement).length, 0);
});

Deno.test("replaceTextStatement: leaves unpublished, archived and unfinished articles alone", () => {
  for (const change of ["telegram_published_at = NULL", "archived = 1", "status = 'pending'"]) {
    const db = openDatabase();
    const statement = replaceTextStatement(readRow(db), "fresh text");
    db.exec(`UPDATE articles SET ${change}`);
    assertEquals(run(db, statement).length, 0, change);
  }
});

Deno.test("splitLongParams: long texts fit into arguments and are stored unchanged", () => {
  const db = openDatabase();
  const stored = `${"я".repeat(MAX_PARAM_CHARS - 1)}😀${"語".repeat(MAX_PARAM_CHARS)}`;
  db.prepare("UPDATE articles SET full_text = ?").run(stored);
  const fresh = `${"a".repeat(MAX_PARAM_CHARS * 2 - 1)}😀 the end`;
  const statement = splitLongParams(replaceTextStatement(readRow(db), fresh));
  const bytes = statement.params.map((value) => new TextEncoder().encode(value).length);
  assert(Math.max(...bytes) < 128 * 1024 - "--params=".length - 1);
  assertEquals(run(db, statement).length, 1);
  assertEquals(readRow(db).full_text, fresh);
  assertEquals(run(db, statement).length, 0);
});

Deno.test("splitLongParams: leaves short values as they are", () => {
  const statement = { sql: "SELECT ? WHERE ? = ''", params: ["x".repeat(MAX_PARAM_CHARS), ""] };
  assertEquals(splitLongParams(statement), statement);
});

Deno.test("restoreStatement: brings back a failed article exactly, and only a failed one", () => {
  const db = openDatabase();
  const backup = readRow(db);
  run(db, replaceTextStatement(backup, "fresh text"));
  assertEquals(run(db, restoreStatement(backup)).length, 0);
  db.exec("UPDATE articles SET status = 'failed', archived = 1, error = 'x', heal_attempts = 2");
  assertEquals(run(db, restoreStatement(backup)).length, 1);
  assertEquals(readRow(db), backup);
});

Deno.test("restoreStatement: covers every column the pipeline can write", async () => {
  const source = await Deno.readTextFile(
    new URL("../../packages/api/src/articles/db.ts", import.meta.url),
  );
  const start = source.indexOf("export async function markArticleReady");
  const body = source.slice(start, source.indexOf("\n}\n", start));
  const written = Array.from(body.matchAll(/"(\w+) = |, "(\w+) = /g), (m) => m[1] ?? m[2]);
  assert(written.length > 10);
  const db = openDatabase();
  const { sql } = restoreStatement(readRow(db));
  for (const column of written) assert(sql.includes(`${column} = `), column);
});

Deno.test("outcomeOf: a ready article is done only when its summary changed", () => {
  const backup = { summary_json: "old" };
  assertEquals(outcomeOf(backup, { status: "ready", summary_json: "old" }), "waiting");
  assertEquals(outcomeOf(backup, { status: "ready", summary_json: "new" }), "done");
  assertEquals(outcomeOf(backup, { status: "pending", summary_json: "old" }), "waiting");
  assertEquals(outcomeOf(backup, { status: "failed", summary_json: "old" }), "failed");
});

Deno.test("batchSize: stays inside the daily budget", () => {
  const budget = { limit: 120, used: 80, reserve: 10, waiting: 5 };
  assertEquals(batchSize(budget, 100), 25);
  assertEquals(batchSize(budget, 10), 10);
  assertEquals(batchSize({ ...budget, used: 119 }, 10), 0);
});
