// Repairs stored articles whose text an older extractor cut short or mixed with other page
// content. See docs/repair-articles.md.
import { parseArgs } from "node:util";
import { classifyArticleContent } from "../packages/api/src/pipeline/article-classifier.ts";
import { extractArticle } from "../packages/api/src/pipeline/extract.ts";
import { appendFollowingPages } from "../packages/api/src/pipeline/multi-page.ts";
import { MAIN_QUEUE_NAME } from "../packages/api/src/pipeline/queue.ts";
import { honorCrawlDelay, robotsAllowsUrl } from "../packages/api/src/pipeline/robots.ts";
import { safeFetchText } from "../packages/api/src/pipeline/ssrf.ts";
import {
  BACKUP_COLUMNS,
  type BackupRow,
  batchSize,
  compareTexts,
  type Damage,
  type Outcome,
  outcomeOf,
  replaceTextStatement,
  restoreStatement,
  splitLongParams,
  type Statement,
} from "./repair-articles/repair.ts";

interface PlanItem {
  id: string;
  url: string;
  source: string;
  damage: Damage;
  missing: number;
  foreign: number;
  storedText: string;
  freshText: string;
}

interface Plan {
  createdAt: string;
  items: PlanItem[];
}

// Written before each remote change, so an interrupted run can be continued or restored.
interface JobState {
  state: "started" | "queued" | "restored";
  at: string;
  backup: BackupRow;
}

type Jobs = Record<string, JobState>;

const PAGE_SIZE = 50;
const REQUEST_GAP_MS = 1_000;
const MIN_TEXT_CHARS = 300;

const { positionals, values: options } = parseArgs({
  args: Deno.args,
  allowPositionals: true,
  options: {
    source: { type: "string", multiple: true, default: [] },
    out: { type: "string", default: ".clipfeed-eval/repair" },
    count: { type: "string", default: "10" },
    reserve: { type: "string", default: "50" },
  },
});

const planPath = `${options.out}/plan.json`;
const jobsPath = `${options.out}/jobs.json`;

function integerOption(name: "count" | "reserve"): number {
  const value = Number(options[name]);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`--${name} must be a non-negative integer.`);
  }
  return value;
}

async function cf(args: string[]): Promise<unknown> {
  const { success, stdout, stderr } = await new Deno.Command("cf", { args }).output();
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  if (!success) throw new Error(`cf ${args[0]} ${args[1]} failed: ${decode(stderr).slice(0, 500)}`);
  return JSON.parse(decode(stdout));
}

async function query<T>(statement: Statement): Promise<T[]> {
  const databaseId = Deno.env.get("CLIPFEED_D1_ID");
  if (!databaseId) throw new Error("Set CLIPFEED_D1_ID to the D1 database id.");
  const { sql, params } = splitLongParams(statement);
  const values = params.map((value) => `--params=${value}`);
  const [result] = await cf(["d1", "query", databaseId, "--sql", sql, ...values]) as {
    success: boolean;
    results: T[];
  }[];
  if (!result?.success) throw new Error("D1 did not confirm the query.");
  return result.results;
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await Deno.readTextFile(path));
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return null;
    throw error;
  }
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await Deno.mkdir(options.out, { recursive: true });
  const temporary = `${path}.tmp`;
  await Deno.writeTextFile(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
  await Deno.rename(temporary, path);
}

async function readPlan(): Promise<Plan> {
  const plan = await readJson<Plan>(planPath);
  if (!plan) throw new Error(`No plan in ${options.out}. Run the plan command first.`);
  return plan;
}

async function listStored(source: string) {
  const rows: { id: string; url: string; full_text: string }[] = [];
  while (true) {
    const page = await query<typeof rows[number]>({
      sql: "SELECT id, url, full_text FROM articles WHERE source = ? AND status = 'ready' " +
        "AND archived = 0 AND telegram_published_at IS NOT NULL AND full_text IS NOT NULL " +
        `AND id > ? ORDER BY id LIMIT ${PAGE_SIZE}`,
      params: [source, rows.at(-1)?.id ?? ""],
    });
    rows.push(...page);
    if (page.length < PAGE_SIZE) return rows;
  }
}

async function planSource(source: string): Promise<PlanItem[]> {
  const robotsCache = new Map<string, string>();
  const cache = {
    get: (key: string) => Promise.resolve(robotsCache.get(key) ?? null),
    put: (key: string, value: string) => Promise.resolve(void robotsCache.set(key, value)),
  } as unknown as Pick<KVNamespace, "get" | "put">;
  const items: PlanItem[] = [];
  const skipped: Record<string, number> = {};
  const skip = (reason: string) => skipped[reason] = (skipped[reason] ?? 0) + 1;
  const rows = await listStored(source);
  for (const { id, url, full_text: storedText } of rows) {
    try {
      const robots = await robotsAllowsUrl(cache, true, url);
      if (!robots.allowed) {
        skip("robots.txt");
        continue;
      }
      const fetchPage = async (pageUrl: string) => {
        await honorCrawlDelay(robots.crawlDelaySeconds);
        await new Promise((resolve) => setTimeout(resolve, REQUEST_GAP_MS));
        return await safeFetchText(pageUrl);
      };
      const firstPage = extractArticle(await fetchPage(url));
      const { textContent } = await appendFollowingPages(firstPage, url, fetchPage);
      const extracted = { ...firstPage, textContent };
      const freshText = extracted.textContent;
      const { damage, missing, foreign } = compareTexts(storedText, freshText);
      if (!damage) continue;
      if (freshText.length < MIN_TEXT_CHARS) skip("live page has too little text");
      else if (classifyArticleContent(extracted).isNonArticle) skip("live page is not an article");
      else items.push({ id, url, source, damage, missing, foreign, storedText, freshText });
    } catch (error) {
      skip(`error: ${error instanceof Error ? error.message : error}`);
    }
  }
  const count = (damage: Damage) => items.filter((item) => item.damage === damage).length;
  console.log(
    `${source}: ${rows.length} checked, ${count("incomplete")} incomplete, ` +
      `${count("foreign-text")} with foreign text`,
  );
  for (const [reason, n] of Object.entries(skipped)) console.log(`  skipped ${n}: ${reason}`);
  return items;
}

async function plan(): Promise<void> {
  if (options.source.length === 0) throw new Error("Name at least one --source.");
  if (await readJson(jobsPath)) {
    throw new Error(`${options.out} holds a started repair. Use another --out for a new plan.`);
  }
  const items = (await Promise.all(options.source.map(planSource))).flat();
  await writeJson(planPath, { createdAt: new Date().toISOString(), items } satisfies Plan);
  console.log(`${items.length} articles to repair, written to ${planPath}. Nothing was changed.`);
}

async function outcomes(jobs: Jobs): Promise<Map<string, Outcome>> {
  const ids = Object.keys(jobs).filter((id) => jobs[id].state === "queued");
  const result = new Map<string, Outcome>();
  for (let i = 0; i < ids.length; i += PAGE_SIZE) {
    const page = ids.slice(i, i + PAGE_SIZE);
    const rows = await query<
      { id: string; status: string; summary_json: string | null }
    >({
      sql: `SELECT id, status, summary_json FROM articles WHERE id IN (${
        page.map(() => "?").join(", ")
      })`,
      params: page,
    });
    for (const row of rows) result.set(row.id, outcomeOf(jobs[row.id].backup, row));
  }
  return result;
}

async function dailyLimit(): Promise<number> {
  const config = await Deno.readTextFile(new URL("../wrangler.toml", import.meta.url));
  const match = config.match(/^DAILY_SUMMARY_LIMIT\s*=\s*"?(\d+)"?/m);
  if (!match) throw new Error("DAILY_SUMMARY_LIMIT is missing from wrangler.toml.");
  return Number(match[1]);
}

async function findQueueId(): Promise<string> {
  const queues = await cf(["queues", "list"]) as { queue_id: string; queue_name: string }[];
  const queue = queues.find((entry) => entry.queue_name === MAIN_QUEUE_NAME);
  if (!queue) throw new Error(`Queue ${MAIN_QUEUE_NAME} not found.`);
  return queue.queue_id;
}

async function apply(): Promise<void> {
  const { items } = await readPlan();
  const jobs = await readJson<Jobs>(jobsPath) ?? {};
  const waiting = [...(await outcomes(jobs)).values()].filter((o) => o === "waiting").length;
  const [usage] = await query<{ used: number }>({
    sql: "SELECT used FROM daily_summary_budget WHERE day = ?",
    params: [new Date().toISOString().slice(0, 10)],
  });
  const budget = {
    limit: await dailyLimit(),
    used: usage?.used ?? 0,
    reserve: integerOption("reserve"),
    waiting,
  };
  const size = batchSize(budget, integerOption("count"));
  const next = items.filter(({ id }) => !jobs[id] || jobs[id].state === "started").slice(0, size);
  console.log(
    `Budget today: ${budget.used} of ${budget.limit} used, ${budget.reserve} reserved, ` +
      `${waiting} still waiting. Queuing ${next.length}.`,
  );
  if (next.length === 0) return;

  const queueId = await findQueueId();
  for (const item of next) {
    let job = jobs[item.id];
    const [row] = await query<BackupRow>({
      sql: `SELECT id, added_via, telegram_published_at, ${BACKUP_COLUMNS.join(", ")} ` +
        "FROM articles WHERE id = ?",
      params: [item.id],
    });
    // A run interrupted after the text was replaced only has the queue message left to send.
    const alreadyReplaced = job?.state === "started" && row?.full_text === item.freshText;
    if (!alreadyReplaced) {
      if (row?.full_text !== item.storedText) {
        console.log(`${item.id}: changed since the plan, skipped`);
        continue;
      }
      job = { state: "started", at: new Date().toISOString(), backup: row };
      jobs[item.id] = job;
      await writeJson(jobsPath, jobs);
      const updated = await query(replaceTextStatement(row, item.freshText));
      if (updated.length !== 1) {
        delete jobs[item.id];
        await writeJson(jobsPath, jobs);
        console.log(`${item.id}: no longer eligible, skipped`);
        continue;
      }
    }
    const message = {
      kind: "resummarize",
      articleId: item.id,
      queueMessageId: crypto.randomUUID(),
    };
    await cf([
      "queues",
      "messages",
      "push",
      queueId,
      "--body",
      JSON.stringify({ body: message, content_type: "json" }),
    ]);
    jobs[item.id] = { ...job, state: "queued", at: new Date().toISOString() };
    await writeJson(jobsPath, jobs);
    console.log(`${item.id}: queued`);
  }
}

async function status(): Promise<void> {
  const { items } = await readPlan();
  const jobs = await readJson<Jobs>(jobsPath) ?? {};
  const current = await outcomes(jobs);
  const count = (outcome: Outcome) => [...current.values()].filter((o) => o === outcome).length;
  const states = Object.values(jobs).map((job) => job.state);
  console.log(
    `${items.length} planned: ${count("done")} done, ${count("waiting")} waiting, ` +
      `${count("failed")} failed, ${states.filter((s) => s === "restored").length} restored, ` +
      `${states.filter((s) => s === "started").length} interrupted, ` +
      `${items.filter(({ id }) => !jobs[id]).length} not started`,
  );
  for (const [id, outcome] of current) if (outcome === "failed") console.log(`${id}: failed`);
}

async function restore(): Promise<void> {
  const jobs = await readJson<Jobs>(jobsPath) ?? {};
  for (const [id, outcome] of await outcomes(jobs)) {
    if (outcome !== "failed") continue;
    const restored = await query(restoreStatement(jobs[id].backup));
    if (restored.length !== 1) {
      console.log(`${id}: no longer failed, skipped`);
      continue;
    }
    jobs[id] = { ...jobs[id], state: "restored", at: new Date().toISOString() };
    await writeJson(jobsPath, jobs);
    console.log(`${id}: restored`);
  }
}

const commands: Record<string, () => Promise<void>> = { plan, apply, status, restore };
const command = commands[positionals[0] ?? ""];
if (!command || positionals.length !== 1) {
  console.error("Usage: deno task repair:articles <plan|apply|status|restore> [options]");
  Deno.exit(2);
}
await command();
