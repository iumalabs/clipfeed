// Idempotent one-time setup for a fork: creates or reuses D1 + KV resources
// in the caller's own Cloudflare account, patches the wrangler.toml
// placeholders, applies migrations remotely, and reports which secrets still
// need setting. Deno.* APIs are fine here — this is a local dev-tooling
// script, not code that ships to the Worker.

const WRANGLER_TOML_PATH = "wrangler.toml";
const D1_DB_NAME = "clipfeed";
const KV_BINDING = "CACHE";
const QUEUE_NAME = "clipfeed-jobs";
const DLQ_NAME = "clipfeed-dlq";
const VECTORIZE_INDEX_NAME = "clipfeed-embeddings";
// Must match EMBEDDING_DIMENSIONS in packages/api/src/search/embeddings.ts — the
// Workers AI model (@cf/baai/bge-m3) that produces the vectors this index
// stores. If that model ever changes, this index has to be recreated at the
// new dimension count (Vectorize can't resize an existing index) — see
// embeddings.ts's assertEmbeddingDimensions, which fails loudly rather than
// silently writing wrong-shaped vectors on a mismatch.
const VECTORIZE_DIMENSIONS = 1024;
const VECTORIZE_METRIC = "cosine";
// Enables the `added_at` range filter semantic dedup/search rely on (see
// embeddings.ts's queryRelatedEmbeddings) — without this metadata index,
// Vectorize would reject a query that filters on it.
const VECTORIZE_METADATA_PROPERTY = "added_at";
// Task 35 Part C: optional article-thumbnail storage (see images.ts,
// docs/architecture.md "Article images") — same "degrades gracefully without it" story
// as Vectorize above: no IMAGES binding simply means downloadAndStoreImage
// skips storing, the pipeline proceeds unchanged.
const R2_BUCKET_NAME = "clipfeed-images";

interface WranglerResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function runWrangler(args: string[]): Promise<WranglerResult> {
  const command = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", "npm:wrangler", ...args],
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  });
  const { code, stdout, stderr } = await command.output();
  return {
    code,
    stdout: new TextDecoder().decode(stdout),
    stderr: new TextDecoder().decode(stderr),
  };
}

// --- Pure, testable wrangler.toml patching logic ---
// Kept separate from the wrangler shell-outs above so it can be unit tested
// against fixture strings without ever invoking wrangler for real.

export function readD1DatabaseId(toml: string): string | null {
  return toml.match(/database_id\s*=\s*"([^"]*)"/)?.[1] ?? null;
}

export function patchD1DatabaseId(toml: string, databaseId: string): string {
  return toml.replace(/database_id\s*=\s*"PLACEHOLDER"/, `database_id = "${databaseId}"`);
}

// Generic [vars] string reader — used for the deployment-vars reminder
// below. Plain `KEY = "value"` lines only (not the [[kv_namespaces]]/[[d1]]
// block-scoped ids above, which have their own dedicated readers because
// they need to be scoped to a specific TOML table).
export function readVarValue(toml: string, key: string): string {
  return toml.match(new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, "m"))?.[1] ?? "";
}

export function setVarValue(toml: string, key: string, value: string): string {
  return toml.replace(
    new RegExp(`^(${key}\\s*=\\s*)"[^"]*"`, "m"),
    (_, prefix: string) => `${prefix}"${value}"`,
  );
}

export function readKvNamespaceId(toml: string): string | null {
  return toml.match(/\[\[kv_namespaces\]\][\s\S]*?id\s*=\s*"([^"]*)"/)?.[1] ?? null;
}

export function patchKvNamespaceId(toml: string, kvId: string): string {
  // Scoped to the [[kv_namespaces]] block so this never touches D1's
  // similarly-shaped `database_id = "PLACEHOLDER"` line.
  return toml.replace(
    /(\[\[kv_namespaces\]\][\s\S]*?id\s*=\s*)"PLACEHOLDER"/,
    `$1"${kvId}"`,
  );
}

export function extractDatabaseId(wranglerOutput: string): string | null {
  return wranglerOutput.match(/database_id\s*=\s*"([0-9a-f-]{36})"/)?.[1] ?? null;
}

export function extractKvId(wranglerOutput: string): string | null {
  return wranglerOutput.match(/\bid\s*=\s*"([0-9a-f]{32})"/)?.[1] ?? null;
}

export function findExistingD1Id(
  databases: { name: string; uuid: string }[],
  dbName: string,
): string | null {
  return databases.find((db) => db.name === dbName)?.uuid ?? null;
}

// `wrangler kv namespace create <binding>` titles the namespace exactly
// <binding> (no project-name prefix, at least on wrangler 4.x) — matched
// this way after a real setup run produced a namespace titled plain "CACHE",
// not "clipfeed-CACHE" as an earlier version of this function assumed.
export function findExistingKvId(
  namespaces: { id: string; title: string }[],
  binding: string,
): string | null {
  return namespaces.find((ns) => ns.title === binding)?.id ?? null;
}

// Unlike D1's database_id / KV's namespace id, a queue's name is not
// account-scoped — it's the literal string already committed in
// wrangler.toml ("clipfeed-jobs"), so there's no placeholder to patch here,
// just an idempotent existence check against `wrangler queues list`'s
// output. That command has no --json flag (unlike `d1 list`), so this
// parses its box-drawing ASCII table instead: every real data/header row
// uses "│" as the cell separator, so splitting on it and checking the
// second column (the name) works; border rows (drawn with ─/┌/├/└, no "│")
// naturally fail the length check below and are skipped.
export function queueExistsInList(listOutput: string, name: string): boolean {
  return listOutput.split("\n").some((line) => {
    const cells = line.split("│").map((c) => c.trim()).filter((c) => c.length > 0);
    return cells.length >= 2 && cells[1] === name;
  });
}

// Same "not account-scoped, no id to patch" shape as queueExistsInList above
// — a Vectorize index's name is the literal string already in wrangler.toml
// ("clipfeed-embeddings"), so this is purely an existence check. Unlike
// `wrangler queues list` (ASCII table only), `wrangler vectorize list
// --json` returns real JSON, so this parses that directly instead of a
// table — simpler, and matches findExistingD1Id/findExistingKvId's
// JSON-list convention above.
export function vectorizeIndexExistsInList(listOutput: string, name: string): boolean {
  try {
    const indexes = JSON.parse(listOutput) as { name: string }[];
    return indexes.some((idx) => idx.name === name);
  } catch {
    return false;
  }
}

// Same "not account-scoped, no id to patch" shape as queueExistsInList/
// vectorizeIndexExistsInList above — an R2 bucket's name is the literal
// string already in wrangler.toml ("clipfeed-images"). Unlike Vectorize's
// `--json` output, `wrangler r2 bucket list` prints plain
// `name:  <value>\ncreation_date:  <value>\n\n` blocks (no JSON flag exists
// for this command), so this matches the `name:` line directly instead of
// parsing a table or JSON.
export function r2BucketExistsInList(listOutput: string, name: string): boolean {
  return listOutput.split("\n").some((line) => {
    const match = line.match(/^name:\s*(\S+)/);
    return match !== null && match[1] === name;
  });
}

// A fork can inherit a wrangler.toml with the ids and public vars of someone
// else's instance. Decides whether the ids belong to the logged-in account: a
// fork's account has neither, so its file is reset to placeholders and setup
// provisions its own resources. Account mismatch on only one id is ambiguous
// (a deleted resource, or a half-edited file) and is left for the user.
export type InstanceOwnership = "own" | "foreign" | "mixed";

export function detectInstanceOwnership(
  toml: string,
  databaseIds: readonly string[],
  namespaceIds: readonly string[],
): InstanceOwnership {
  const known = [
    { id: readD1DatabaseId(toml), accountIds: databaseIds },
    { id: readKvNamespaceId(toml), accountIds: namespaceIds },
  ].filter(({ id }) => id !== null && id !== "PLACEHOLDER")
    .map(({ id, accountIds }) => accountIds.includes(id!));
  if (known.every((found) => found)) return "own";
  return known.some((found) => found) ? "mixed" : "foreign";
}

// Public values that only make sense for the instance they were set for.
export const INSTANCE_VARS = [
  "PUBLIC_BASE_URL",
  "REPO_URL",
  "TELEGRAM_CHANNEL_ID",
  "TELEGRAM_CHANNEL_URL",
  "TURNSTILE_SITE_KEY",
  "CONTACT_EMAIL",
] as const;

export function resetD1DatabaseId(toml: string): string {
  return toml.replace(/^(database_id\s*=\s*)"[^"]*"/m, '$1"PLACEHOLDER"');
}

export function resetKvNamespaceId(toml: string): string {
  return toml.replace(/(\[\[kv_namespaces\]\][\s\S]*?^id\s*=\s*)"[^"]*"/m, '$1"PLACEHOLDER"');
}

export function resetInstanceConfig(toml: string): string {
  let next = resetKvNamespaceId(resetD1DatabaseId(toml));
  for (const key of INSTANCE_VARS) next = setVarValue(next, key, "");
  return next;
}

// --- Orchestration ---

async function listOrExit<T>(args: string[], what: string): Promise<T[]> {
  const result = await runWrangler(args);
  if (result.code === 0) {
    try {
      const parsed = JSON.parse(result.stdout);
      if (Array.isArray(parsed)) return parsed as T[];
    } catch {
      // Reported below.
    }
  }
  console.error(`Could not list ${what}, so setup can't tell whose ids are in wrangler.toml:\n`);
  console.error(result.stderr || result.stdout);
  console.error("Nothing was changed. Fix the above and re-run `deno task setup`.");
  Deno.exit(1);
}

async function resetForeignInstance(toml: string): Promise<string> {
  const databases = await listOrExit<{ uuid: string }>(["d1", "list", "--json"], "D1 databases");
  const namespaces = await listOrExit<{ id: string }>(
    ["kv", "namespace", "list"],
    "KV namespaces",
  );
  const ownership = detectInstanceOwnership(
    toml,
    databases.map(({ uuid }) => uuid),
    namespaces.map(({ id }) => id),
  );
  if (ownership === "own") return toml;
  if (ownership === "mixed") {
    console.error(
      "Only one of the D1 and KV ids in wrangler.toml exists in this Cloudflare account.\n" +
        'Set the wrong one to "PLACEHOLDER" and re-run `deno task setup`. Nothing was changed.',
    );
    Deno.exit(1);
  }
  console.log(
    "wrangler.toml describes another instance: its D1 and KV ids are not in this account.",
  );
  console.log(`Replacing the ids with your own and clearing ${INSTANCE_VARS.join(", ")}.\n`);
  return resetInstanceConfig(toml);
}

async function ensureAuthenticated(): Promise<void> {
  const result = await runWrangler(["whoami"]);
  if (!/you are logged in/i.test(result.stdout)) {
    console.error("Not logged in to Cloudflare. Run this, then re-run `deno task setup`:\n");
    console.error("  deno run -A npm:wrangler login\n");
    Deno.exit(1);
  }
  console.log("✓ Authenticated with Cloudflare\n");
}

async function ensureD1(toml: string, created: string[], reused: string[]): Promise<string> {
  if (readD1DatabaseId(toml) !== "PLACEHOLDER") {
    reused.push(`D1 database_id already set in wrangler.toml (${readD1DatabaseId(toml)})`);
    return toml;
  }

  const list = await runWrangler(["d1", "list", "--json"]);
  let existingId: string | null = null;
  if (list.code === 0) {
    try {
      const databases = JSON.parse(list.stdout) as { name: string; uuid: string }[];
      existingId = findExistingD1Id(databases, D1_DB_NAME);
    } catch {
      // Unparseable list output — fall through to create.
    }
  }

  if (existingId) {
    reused.push(`D1 database "${D1_DB_NAME}" (${existingId})`);
    return patchD1DatabaseId(toml, existingId);
  }

  const create = await runWrangler(["d1", "create", D1_DB_NAME]);
  const newId = extractDatabaseId(create.stdout);
  if (!newId) {
    console.error("Could not parse a database_id from `wrangler d1 create` output:\n");
    console.error(create.stdout || create.stderr);
    Deno.exit(1);
  }
  created.push(`D1 database "${D1_DB_NAME}" (${newId})`);
  return patchD1DatabaseId(toml, newId);
}

async function ensureKv(toml: string, created: string[], reused: string[]): Promise<string> {
  if (readKvNamespaceId(toml) !== "PLACEHOLDER") {
    reused.push(`KV namespace id already set in wrangler.toml (${readKvNamespaceId(toml)})`);
    return toml;
  }

  const list = await runWrangler(["kv", "namespace", "list"]);
  let existingId: string | null = null;
  if (list.code === 0) {
    try {
      const namespaces = JSON.parse(list.stdout) as { id: string; title: string }[];
      existingId = findExistingKvId(namespaces, KV_BINDING);
    } catch {
      // Unparseable list output — fall through to create.
    }
  }

  if (existingId) {
    reused.push(`KV namespace for ${KV_BINDING} (${existingId})`);
    return patchKvNamespaceId(toml, existingId);
  }

  const create = await runWrangler(["kv", "namespace", "create", KV_BINDING]);
  const newId = extractKvId(create.stdout);
  if (!newId) {
    console.error("Could not parse a namespace id from `wrangler kv namespace create` output:\n");
    console.error(create.stdout || create.stderr);
    Deno.exit(1);
  }
  created.push(`KV namespace for ${KV_BINDING} (${newId})`);
  return patchKvNamespaceId(toml, newId);
}

async function ensureQueue(name: string, created: string[], reused: string[]): Promise<void> {
  const list = await runWrangler(["queues", "list"]);
  if (list.code === 0 && queueExistsInList(list.stdout, name)) {
    reused.push(`Queue "${name}" already exists`);
    return;
  }

  const create = await runWrangler(["queues", "create", name]);
  if (create.code !== 0) {
    console.error(`Could not create queue "${name}":\n`);
    console.error(create.stdout || create.stderr);
    Deno.exit(1);
  }
  created.push(`Queue "${name}"`);
}

// Embeddings infrastructure (Task 27, docs/semantic-search.md "Semantic dedup & search") —
// optional in the sense that everything degrades gracefully without it (see
// embeddings.ts), but this is the one-time provisioning step that turns
// that degraded mode on. Two calls: the index itself, then a metadata
// index on `added_at` so the 72h-window filter semantic dedup/search rely
// on (queryRelatedEmbeddings) is actually queryable. The metadata-index
// call is best-effort — a failure there (e.g. it already exists, under
// wrangler CLI output this script hasn't been verified against for every
// wrangler version) is logged but not fatal, since a missing metadata
// index only degrades the window filter, not the index's basic usability.
async function ensureVectorize(created: string[], reused: string[]): Promise<void> {
  const list = await runWrangler(["vectorize", "list", "--json"]);
  if (list.code === 0 && vectorizeIndexExistsInList(list.stdout, VECTORIZE_INDEX_NAME)) {
    reused.push(`Vectorize index "${VECTORIZE_INDEX_NAME}" already exists`);
  } else {
    const create = await runWrangler([
      "vectorize",
      "create",
      VECTORIZE_INDEX_NAME,
      `--dimensions=${VECTORIZE_DIMENSIONS}`,
      `--metric=${VECTORIZE_METRIC}`,
    ]);
    if (create.code !== 0) {
      console.error(`Could not create Vectorize index "${VECTORIZE_INDEX_NAME}":\n`);
      console.error(create.stdout || create.stderr);
      Deno.exit(1);
    }
    created.push(
      `Vectorize index "${VECTORIZE_INDEX_NAME}" (${VECTORIZE_DIMENSIONS} dims, ${VECTORIZE_METRIC})`,
    );
  }

  const metaCreate = await runWrangler([
    "vectorize",
    "create-metadata-index",
    VECTORIZE_INDEX_NAME,
    `--property-name=${VECTORIZE_METADATA_PROPERTY}`,
    "--type=string",
  ]);
  if (metaCreate.code === 0) {
    created.push(`Vectorize metadata index on "${VECTORIZE_METADATA_PROPERTY}"`);
  } else if (/already exists|duplicate/i.test(metaCreate.stdout + metaCreate.stderr)) {
    reused.push(`Vectorize metadata index on "${VECTORIZE_METADATA_PROPERTY}" already exists`);
  } else {
    console.warn(
      `Warning: could not confirm the Vectorize metadata index on "${VECTORIZE_METADATA_PROPERTY}" ` +
        `(semantic dedup/search's time-window filter may not work until this is created manually):\n`,
    );
    console.warn(metaCreate.stdout || metaCreate.stderr);
  }
}

// Task 35 Part C: article-thumbnail storage (see images.ts, docs/architecture.md
// "Article images") — a create-or-reuse existence check, same pattern as
// ensureQueue/ensureVectorize above, since a bucket name (unlike D1/KV) has
// no id to patch into wrangler.toml.
async function ensureR2Bucket(created: string[], reused: string[]): Promise<void> {
  const list = await runWrangler(["r2", "bucket", "list"]);
  if (list.code === 0 && r2BucketExistsInList(list.stdout, R2_BUCKET_NAME)) {
    reused.push(`R2 bucket "${R2_BUCKET_NAME}" already exists`);
    return;
  }

  const create = await runWrangler(["r2", "bucket", "create", R2_BUCKET_NAME]);
  if (create.code !== 0) {
    console.error(`Could not create R2 bucket "${R2_BUCKET_NAME}":\n`);
    console.error(create.stdout || create.stderr);
    Deno.exit(1);
  }
  created.push(`R2 bucket "${R2_BUCKET_NAME}"`);
}

async function applyMigrations(): Promise<void> {
  console.log("Applying D1 migrations to the remote database...\n");
  const result = await runWrangler(["d1", "migrations", "apply", "DB", "--remote"]);
  console.log(result.stdout);
  if (result.code !== 0) {
    console.error(result.stderr);
    console.error("Migration failed — fix the above and re-run `deno task setup`.");
    Deno.exit(1);
  }
}

// These [vars] depend on the fork and are not provisioned by setup.
function printDeploymentVarsReminder(toml: string): void {
  const repoUrl = readVarValue(toml, "REPO_URL");
  const publicBaseUrl = readVarValue(toml, "PUBLIC_BASE_URL");
  if (repoUrl && publicBaseUrl) return;

  console.log("Deployment vars still unset in wrangler.toml [vars]:");
  if (!repoUrl) {
    console.log('  REPO_URL (e.g. "https://github.com/you/clipfeed")');
    console.log("    Shows a GitHub icon link in the header and the footer's license link.");
    console.log("    Both stay hidden while this is empty.");
  }
  if (!publicBaseUrl) {
    console.log('  PUBLIC_BASE_URL (e.g. "https://your-domain.com")');
    console.log(
      '    Must match the custom domain your Worker is attached to (see "Deploy your own"',
    );
    console.log(
      "    below) — Telegram post links (the drip post's card link, the digest footer) depend",
    );
    console.log("    on it. Left empty, those links are simply omitted, not broken.");
  }
  console.log();
}

function printChecklist(created: string[], reused: string[]): void {
  console.log("\n──────────────────────────────────────────");
  console.log("Setup summary");
  console.log("──────────────────────────────────────────");
  if (created.length > 0) {
    console.log("Created:");
    for (const item of created) console.log(`  - ${item}`);
  }
  if (reused.length > 0) {
    console.log("Reused / already configured:");
    for (const item of reused) console.log(`  - ${item}`);
  }
  console.log("\nManual steps remaining:");
  console.log(
    "  - wrangler.toml was patched with real IDs. Commit it, or, to deploy from GitHub Actions",
  );
  console.log(
    "    without committing them, set them as repository variables (see README.md).",
  );
  console.log(
    "  - AI Gateway: create an authenticated Gateway with Unified Billing credits and no",
  );
  console.log("    provider keys. There is no provider credential to configure.");
  console.log(
    "  - Embeddings (semantic dedup & search): EMBEDDING_MODEL/SEMANTIC_DEDUP_*/SEARCH_RATE_PER_MIN",
  );
  console.log(
    "    already have working [vars] defaults in wrangler.toml — nothing else to configure.",
  );
  console.log("  - Set up Cloudflare Access in front of the Worker (a later task automates this).");
  console.log("  - Deploy: deno task deploy");
  console.log("──────────────────────────────────────────");
}

async function main(): Promise<void> {
  console.log("ClipFeed setup\n");

  await ensureAuthenticated();

  let toml = await Deno.readTextFile(WRANGLER_TOML_PATH);
  const created: string[] = [];
  const reused: string[] = [];

  toml = await resetForeignInstance(toml);
  toml = await ensureD1(toml, created, reused);
  toml = await ensureKv(toml, created, reused);

  await Deno.writeTextFile(WRANGLER_TOML_PATH, toml);
  console.log("✓ wrangler.toml updated in place (left uncommitted — review before committing)\n");

  await ensureQueue(QUEUE_NAME, created, reused);
  // The dead-letter queue (see wrangler.toml's dead_letter_queue on the
  // main consumer) — same provisioning story, no id/placeholder to patch,
  // just needs to exist before deploy or `wrangler deploy` fails outright
  // (Cloudflare validates dead_letter_queue references at deploy time).
  await ensureQueue(DLQ_NAME, created, reused);
  await ensureVectorize(created, reused);
  await ensureR2Bucket(created, reused);
  await applyMigrations();
  console.log();
  console.log(
    "Create an authenticated AI Gateway without provider keys, enable Workers AI Unified Billing, " +
      "load credits, and set CF_AI_GATEWAY_ID in wrangler.toml (default: default).",
  );
  console.log();
  printDeploymentVarsReminder(toml);
  printChecklist(created, reused);
}

if (import.meta.main) {
  await main();
}
