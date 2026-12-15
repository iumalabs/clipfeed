import { dirname, join } from "node:path";
import {
  compareSuiteRuns,
  createCloudflareInvoker,
  type EvalCase,
  type Metrics,
  type ModelSpec,
  renderComparisonReport,
  renderSuiteReport,
  requireUnifiedGateway,
  rerunSuite,
  runSuite,
  scoreRun,
  type SuiteAdapter,
  type SuiteRun,
  validateSuiteRun,
} from "../packages/eval/src/mod.ts";
import { readDataset } from "./model-eval/dataset.ts";
import { models } from "./model-eval/providers.ts";
import {
  createSummaryVariants,
  isSummaryLanguage,
  type SummaryCase,
  type SummaryLanguage,
  summarySuite,
  toSummaryDataset,
} from "./model-eval/summary-suite.ts";
import {
  createSlangBotVariants,
  SAMPLE_SLANGBOT_DATASET,
  slangBotEntrySuite,
} from "./model-eval/slangbot-suite.ts";

function options(args: string[], supported: string[]): Map<string, string> {
  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    const value = args[i + 1];
    if (!supported.includes(key) || !value || value.startsWith("--") || values.has(key)) {
      throw new Error(`Invalid option: ${key}.`);
    }
    values.set(key, value);
  }
  return values;
}

function env(name: string): string {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error(`Set ${name} in your environment.`);
  return value;
}

async function writePrivate(path: string, content: string, overwrite = true): Promise<void> {
  await Deno.mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await Deno.writeTextFile(path, content, { createNew: !overwrite, mode: 0o600 });
}

function modelSpecsFor(ids: string[]): ModelSpec[] {
  const selected = models.filter((model) => ids.includes(model.id));
  if (selected.length !== ids.length || !selected.length) {
    throw new Error("Unknown or duplicate model ID.");
  }
  return selected.map((model) => ({
    id: model.id,
    name: model.name,
    provider: model.provider,
    protocol: model.protocol,
    inputPricePerMillion: model.inputPrice,
    outputPricePerMillion: model.outputPrice,
    ...(model.options ? { options: model.options } : {}),
  }));
}

function parseLanguages(raw: string | undefined): SummaryLanguage[] {
  if (!raw) return ["ru", "en"];
  const languages = raw.split(",");
  if (
    !languages.length || new Set(languages).size !== languages.length ||
    languages.some((language) => !isSummaryLanguage(language))
  ) {
    throw new Error("Choose ru, en, or ru,en for --languages.");
  }
  return languages as SummaryLanguage[];
}

function defaultOutDir(prefix: string): string {
  return join(".clipfeed-eval", `${prefix}-${new Date().toISOString().replaceAll(":", "-")}`);
}

async function gatewayInvoker() {
  const access = await requireUnifiedGateway({
    account: env("CLOUDFLARE_ACCOUNT_ID"),
    token: env("CLOUDFLARE_API_TOKEN"),
    gateway: env("CF_AI_GATEWAY_ID"),
  });
  return createCloudflareInvoker(access);
}

type ErasedSuiteAdapter = SuiteAdapter<EvalCase, unknown, Metrics>;

function suiteFor(id: string): ErasedSuiteAdapter {
  if (id === summarySuite.id) return summarySuite as unknown as ErasedSuiteAdapter;
  if (id === slangBotEntrySuite.id) return slangBotEntrySuite as unknown as ErasedSuiteAdapter;
  throw new Error(`Unknown suite: ${id}.`);
}

async function variantsFor(
  suiteId: string,
  flags: Map<string, string>,
  defaultModels: string[],
  defaultLanguages: SummaryLanguage[] = ["ru", "en"],
) {
  const modelIds = flags.get("--models")?.split(",") ?? defaultModels;
  if (suiteId === summarySuite.id) {
    const languages = flags.has("--languages")
      ? parseLanguages(flags.get("--languages"))
      : defaultLanguages;
    return await createSummaryVariants(modelIds, languages);
  }
  return await createSlangBotVariants(modelSpecsFor(modelIds));
}

async function datasetFor(suiteId: string, datasetPath: string | undefined, split?: string) {
  if (suiteId === summarySuite.id) {
    const raw = JSON.parse(await Deno.readTextFile(datasetPath ?? ".clipfeed-eval/dataset.json"));
    const parsed = await readDataset(raw);
    if (split) {
      if (!["pilot", "development", "holdout"].includes(split)) throw new Error("Unknown split.");
      parsed.articles = parsed.articles.filter((article) => article.split === split);
    }
    if (!parsed.articles.length) throw new Error("No articles in the selected split.");
    return toSummaryDataset(parsed);
  }
  const raw = datasetPath
    ? JSON.parse(await Deno.readTextFile(datasetPath))
    : SAMPLE_SLANGBOT_DATASET;
  return await slangBotEntrySuite.validateDataset(raw);
}

async function commandRun(args: string[]): Promise<void> {
  const flags = options(args, [
    "--suite",
    "--dataset",
    "--models",
    "--languages",
    "--split",
    "--out-dir",
    "--baseline",
  ]);
  const suiteId = flags.get("--suite");
  if (!suiteId) throw new Error("Provide --suite clipfeed-summary or --suite slangbot-entry.");
  const suite = suiteFor(suiteId);
  const dataset = await datasetFor(suiteId, flags.get("--dataset"), flags.get("--split"));
  const variants = await variantsFor(suiteId, flags, models.map((model) => model.id));
  const outDir = flags.get("--out-dir") ?? defaultOutDir(suiteId.replaceAll(".", "-"));
  const invoke = await gatewayInvoker();
  console.log("Evaluation started.");
  let completed = 0;
  const total = dataset.cases.length * variants.length;
  const run = await runSuite({
    suite,
    dataset,
    variants,
    invoke,
    ...(flags.has("--baseline") ? { baselineVariantId: flags.get("--baseline")! } : {}),
    onCase: (result) => {
      completed++;
      console.log(
        `Completed ${completed}/${total} · ${result.caseId} · ${result.variantId} · ${result.attempts.length} request(s) · ${result.status}`,
      );
    },
  });
  await writePrivate(join(outDir, "run.json"), JSON.stringify(run, null, 2) + "\n", false);
  const htmlPath = join(outDir, "report.html");
  await writePrivate(htmlPath, renderSuiteReport(run));
  console.log(`Evaluation run saved to ${join(outDir, "run.json")}. Open ${htmlPath}.`);
}

async function commandRerun(args: string[]): Promise<void> {
  const flags = options(args, [
    "--input",
    "--models",
    "--languages",
    "--out-dir",
    "--baseline",
  ]);
  const input = flags.get("--input");
  if (!input) throw new Error("Provide --input pointing to a saved run.json.");
  const previous = validateSuiteRun<SummaryCase>(
    JSON.parse(await Deno.readTextFile(input)),
  );
  const suite = suiteFor(previous.suite.id);
  const defaultModels = [...new Set(previous.variants.map((variant) => variant.model.id))];
  const defaultLanguages = [
    ...new Set(
      previous.variants.flatMap((variant) =>
        isSummaryLanguage(variant.parameters.language) ? [variant.parameters.language] : []
      ),
    ),
  ];
  const variants = await variantsFor(
    previous.suite.id,
    flags,
    defaultModels,
    defaultLanguages.length ? defaultLanguages : ["ru", "en"],
  );
  const invoke = await gatewayInvoker();
  const run = await rerunSuite(previous, {
    suite,
    variants,
    invoke,
    ...(flags.has("--baseline") ? { baselineVariantId: flags.get("--baseline")! } : {}),
  });
  const outDir = flags.get("--out-dir") ??
    defaultOutDir(`${previous.suite.id.replaceAll(".", "-")}-rerun`);
  await writePrivate(join(outDir, "run.json"), JSON.stringify(run, null, 2) + "\n", false);
  const htmlPath = join(outDir, "report.html");
  await writePrivate(htmlPath, renderSuiteReport(run));
  console.log(`Rerun saved to ${join(outDir, "run.json")}. Open ${htmlPath}.`);
}

async function commandScore(args: string[]): Promise<void> {
  const flags = options(args, ["--input", "--reviews", "--out", "--out-json"]);
  const input = flags.get("--input");
  if (!input) throw new Error("Provide --input pointing to a saved run.json.");
  const raw = validateSuiteRun(JSON.parse(await Deno.readTextFile(input)));
  const suite = suiteFor(raw.suite.id);
  const reviewPath = flags.get("--reviews");
  const reviews = reviewPath
    ? JSON.parse(await Deno.readTextFile(reviewPath)) as unknown
    : undefined;
  if (reviews !== undefined && !Array.isArray(reviews)) {
    throw new Error("Reviews must be an array.");
  }
  const scored = scoreRun(raw, suite, {
    ...(reviews !== undefined ? { reviews: reviews as unknown[] } : {}),
    scoredAt: new Date(),
  });
  const jsonPath = flags.get("--out-json") ?? join(dirname(input), "run.scored.json");
  const htmlPath = flags.get("--out") ?? join(dirname(input), "run.scored.html");
  await writePrivate(jsonPath, JSON.stringify(scored, null, 2) + "\n", true);
  await writePrivate(htmlPath, renderSuiteReport(scored), true);
  console.log(`Scored run saved to ${jsonPath}. Open ${htmlPath}.`);
}

async function commandReport(args: string[]): Promise<void> {
  const flags = options(args, ["--input", "--baseline", "--out"]);
  const input = flags.get("--input");
  if (!input) throw new Error("Provide --input pointing to a saved run.json.");
  const run = validateSuiteRun(JSON.parse(await Deno.readTextFile(input)));
  const path = flags.get("--out") ?? join(dirname(input), "report.html");
  await writePrivate(
    path,
    renderSuiteReport(run, {
      ...(flags.has("--baseline") ? { baselineVariantId: flags.get("--baseline")! } : {}),
    }),
  );
  console.log(`Report saved to ${path}`);
}

async function commandCompare(args: string[]): Promise<void> {
  const flags = options(args, [
    "--baseline",
    "--candidate",
    "--baseline-variant",
    "--candidate-variant",
    "--out",
    "--out-json",
  ]);
  const baselinePath = flags.get("--baseline");
  const candidatePath = flags.get("--candidate");
  if (!baselinePath || !candidatePath) {
    throw new Error("Provide --baseline and --candidate report JSON paths.");
  }
  const baseline = validateSuiteRun(JSON.parse(await Deno.readTextFile(baselinePath)));
  const candidate = validateSuiteRun(JSON.parse(await Deno.readTextFile(candidatePath)));
  const comparison = compareSuiteRuns(baseline, candidate, {
    ...(flags.has("--baseline-variant")
      ? { baselineVariantId: flags.get("--baseline-variant")! }
      : {}),
    ...(flags.has("--candidate-variant")
      ? { candidateVariantId: flags.get("--candidate-variant")! }
      : {}),
  });
  const outDir = dirname(baselinePath);
  const htmlPath = flags.get("--out") ?? join(outDir, "comparison.html");
  const jsonPath = flags.get("--out-json") ?? join(outDir, "comparison.json");
  await writePrivate(htmlPath, renderComparisonReport(comparison));
  await writePrivate(
    jsonPath,
    JSON.stringify(
      {
        suite: baseline.suite,
        dataset: baseline.dataset,
        baseline: comparison.baseline.summary,
        candidate: comparison.candidate.summary,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(`Comparison saved to ${htmlPath} and ${jsonPath}.`);
}

async function main(args: string[]): Promise<void> {
  const [command, ...rest] = args;
  if (command === "run") return await commandRun(rest);
  if (command === "rerun") return await commandRerun(rest);
  if (command === "score") return await commandScore(rest);
  if (command === "report") return await commandReport(rest);
  if (command === "compare") return await commandCompare(rest);
  if (command === undefined || command === "--help") {
    console.log(
      "deno task eval:suite run --suite clipfeed-summary|slangbot-entry [--dataset path] [--models id,id] [--languages ru,en] [--split pilot] [--out-dir dir]\n" +
        "deno task eval:suite rerun --input run.json [--models id,id] [--languages ru,en] [--out-dir dir]\n" +
        "deno task eval:suite score --input run.json [--reviews path] [--out-json path] [--out path]\n" +
        "deno task eval:suite report --input run.json [--baseline variantId] [--out path]\n" +
        "deno task eval:suite compare --baseline run.json --candidate run.json [--baseline-variant id] [--candidate-variant id] [--out path] [--out-json path]",
    );
    return;
  }
  throw new Error("Unknown command. Use --help for usage.");
}

if (import.meta.main) {
  try {
    await main(Deno.args);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Evaluation failed.");
    Deno.exitCode = 1;
  }
}

// Re-export helpers for tests/other tooling without making this module a
// product suite dependency.
export type { SuiteRun };
export { datasetFor, variantsFor };
