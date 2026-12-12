import { dirname, join } from "node:path";
import { type CloudflareAccess, object, readDataset, sampleD1 } from "./model-eval/dataset.ts";
import { models, requestModel } from "./model-eval/providers.ts";
import { renderFaithfulnessReport } from "./model-eval/faithfulness-report.ts";
import { faithfulnessModels, runFaithfulnessEval } from "./model-eval/faithfulness-run.ts";
import {
  runFaithfulnessShadow,
  sampleFaithfulnessShadow,
} from "./model-eval/faithfulness-shadow.ts";
import { renderFaithfulnessShadowReport } from "./model-eval/faithfulness-shadow-report.ts";
import { combineReportRuns, readReviews, renderReport } from "./model-eval/report.ts";
import {
  type EvalRun,
  type Language,
  runEval,
  summaryReplayMaxArticles,
  summaryReplayModelIds,
  summaryReplayRequestTimeoutMs,
} from "./model-eval/run.ts";
import { sampleRankerCandidates, validateRankerDataset } from "./model-eval/ranker-dataset.ts";
import { renderRankerReport, renderRankerReview } from "./model-eval/ranker-report.ts";
import { runRankerEval } from "./model-eval/ranker-run.ts";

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

function access(): CloudflareAccess {
  return { account: env("CLOUDFLARE_ACCOUNT_ID"), token: env("CLOUDFLARE_API_TOKEN") };
}

async function writePrivate(
  path: string,
  content: string,
  overwrite = false,
): Promise<void> {
  await Deno.mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await Deno.writeTextFile(path, content, { createNew: !overwrite, mode: 0o600 });
}

async function readSummaryRun(path: string): Promise<EvalRun> {
  const value = object(JSON.parse(await Deno.readTextFile(path)));
  if (value.version !== 1 || !Array.isArray(value.models) || !Array.isArray(value.cases)) {
    throw new Error("Expected a version 1 ClipFeed report.");
  }
  await readDataset(value.dataset);
  return value as unknown as EvalRun;
}

async function main(args: string[]): Promise<void> {
  const [command, ...rest] = args;
  if (command === "sample") {
    const flags = options(rest, ["--out", "--size", "--recent-days", "--exclude"]);
    const size = Number(flags.get("--size") ?? "5");
    if (!Number.isInteger(size) || size < 1 || size > 40) {
      throw new Error("Choose a sample size between 1 and 40.");
    }
    const path = flags.get("--out") ?? ".clipfeed-eval/dataset.json";
    const recentDays = flags.get("--recent-days");
    const exclude = flags.get("--exclude");
    let recent: { since: string; excludedIds: Set<string> } | undefined;
    if (exclude && !recentDays) throw new Error("Use --exclude with --recent-days.");
    if (recentDays) {
      const days = Number(recentDays);
      if (!Number.isInteger(days) || days < 1 || days > 30) {
        throw new Error("Choose a recent window between 1 and 30 days.");
      }
      const prior = await Promise.all(
        (exclude?.split(",") ?? []).map(async (file) =>
          await readDataset(JSON.parse(await Deno.readTextFile(file)))
        ),
      );
      recent = {
        since: new Date(Date.now() - days * 86_400_000).toISOString(),
        excludedIds: new Set(prior.flatMap(({ articles }) => articles.map(({ id }) => id))),
      };
    }
    const dataset = await sampleD1(access(), env("CLIPFEED_D1_ID"), size, fetch, recent);
    await writePrivate(path, JSON.stringify(dataset, null, 2) + "\n");
    console.log(`Sample saved to ${path}`);
    return;
  }
  if (command === "ranker-sample") {
    const flags = options(rest, ["--out"]);
    const path = flags.get("--out") ?? ".clipfeed-eval/ranker-dataset.json";
    const dataset = validateRankerDataset(await sampleRankerCandidates());
    await writePrivate(path, JSON.stringify(dataset, null, 2) + "\n");
    console.log(
      `Saved ${dataset.candidates.length} private pre-ranking candidates (${dataset.version}) to ${path}`,
    );
    return;
  }
  if (command === "ranker-run") {
    const flags = options(rest, ["--dataset", "--out-dir"]);
    const datasetPath = flags.get("--dataset") ?? ".clipfeed-eval/ranker-dataset.json";
    const dataset = validateRankerDataset(
      JSON.parse(await Deno.readTextFile(datasetPath)),
    );
    const gateway = { ...access(), gateway: env("CF_AI_GATEWAY_ID") };
    const outDir = flags.get("--out-dir") ??
      join(".clipfeed-eval", `ranker-${new Date().toISOString().replaceAll(":", "-")}`);
    await Deno.mkdir(outDir, { recursive: true, mode: 0o700 });
    const run = await runRankerEval(gateway, dataset);
    await writePrivate(join(outDir, "report.json"), JSON.stringify(run, null, 2) + "\n");
    const reviewPath = join(outDir, "review.html");
    await writePrivate(reviewPath, renderRankerReview(dataset));
    if (run.models.filter((model) => model.kind !== "fallback").every((model) => model.error)) {
      Deno.exitCode = 1;
      console.error(`All model routes failed. Results saved to ${join(outDir, "report.json")}`);
    } else {
      console.log(`Ranker results saved. Open ${reviewPath} for blind review.`);
    }
    return;
  }
  if (command === "ranker-review") {
    const flags = options(rest, ["--dataset", "--out"]);
    const input = flags.get("--dataset") ?? ".clipfeed-eval/ranker-dataset.json";
    const dataset = JSON.parse(await Deno.readTextFile(input));
    const path = flags.get("--out") ?? join(dirname(input), "review.html");
    await writePrivate(path, renderRankerReview(dataset), true);
    console.log(`Blind ranker review saved to ${path}`);
    return;
  }
  if (command === "ranker-report") {
    const flags = options(rest, ["--input", "--reviews", "--out"]);
    const input = flags.get("--input");
    if (!input) throw new Error("Provide --input pointing to a private ranker report.json.");
    const value = JSON.parse(await Deno.readTextFile(input));
    const reviewPath = flags.get("--reviews");
    const reviews = reviewPath ? JSON.parse(await Deno.readTextFile(reviewPath)) : undefined;
    const path = flags.get("--out") ?? join(dirname(input), "report.review.html");
    await writePrivate(path, renderRankerReport(value, reviews), true);
    console.log(`Ranker report saved to ${path}`);
    return;
  }
  if (command === "run" || command === "summary-replay") {
    const recentReplay = command === "summary-replay";
    const flags = options(
      rest,
      recentReplay
        ? ["--dataset", "--out-dir"]
        : ["--dataset", "--out-dir", "--models", "--languages", "--split"],
    );
    const dataset = await readDataset(
      JSON.parse(await Deno.readTextFile(flags.get("--dataset") ?? ".clipfeed-eval/dataset.json")),
    );
    const split = flags.get("--split");
    if (split && !["pilot", "development", "holdout"].includes(split)) {
      throw new Error("Unknown split.");
    }
    if (recentReplay) {
      if (!dataset.recentSince || !Number.isFinite(Date.parse(dataset.recentSince))) {
        throw new Error("Create a recent snapshot with sample --recent-days first.");
      }
      if (dataset.articles.length > summaryReplayMaxArticles) {
        throw new Error(`Limit summary replay to ${summaryReplayMaxArticles} articles.`);
      }
    } else {
      dataset.articles = dataset.articles.filter((article) =>
        split ? article.split === split : article.split !== "holdout"
      );
    }
    if (!dataset.articles.length) throw new Error("No articles in the selected split.");
    const modelIds = recentReplay
      ? [...summaryReplayModelIds]
      : flags.get("--models")?.split(",") ?? models.map((model) => model.id);
    const languages = recentReplay ? ["ru"] : flags.get("--languages")?.split(",") ?? ["ru", "en"];
    if (
      languages.some((language) => language !== "ru" && language !== "en") ||
      new Set(languages).size !== languages.length
    ) {
      throw new Error("Choose ru, en, or ru,en for --languages.");
    }
    const gateway = { ...access(), gateway: env("CF_AI_GATEWAY_ID") };
    const outDir = flags.get("--out-dir") ??
      join(".clipfeed-eval", new Date().toISOString().replaceAll(":", "-"));
    await Deno.mkdir(dirname(outDir), { recursive: true, mode: 0o700 });
    await Deno.mkdir(outDir, { mode: 0o700 });
    console.log("Evaluation started.");
    const total = dataset.articles.length * languages.length * modelIds.length;
    let completed = 0;
    const run = await runEval(
      dataset,
      modelIds,
      languages as Language[],
      (model, system, user, budget) =>
        requestModel(
          gateway,
          model,
          system,
          user,
          budget,
          fetch,
          recentReplay ? summaryReplayRequestTimeoutMs : undefined,
        ),
      {
        recentReplay,
        onCase: ({ modelId, attempts }) =>
          console.log(
            `Completed ${++completed}/${total} · ${modelId} · ${attempts.length} request(s) · ${
              attempts.at(-1)?.summary ? "valid" : "failed"
            }`,
          ),
      },
    );
    const path = join(outDir, "report.html");
    await writePrivate(join(outDir, "report.json"), JSON.stringify(run, null, 2) + "\n");
    await writePrivate(path, renderReport(run));
    if (run.cases.every((row) => row.attempts.every((attempt) => attempt.error))) {
      Deno.exitCode = 1;
      console.error(`All inference requests failed. Report saved to ${path}`);
    } else {
      console.log(`Report saved to ${path}`);
    }
    return;
  }
  if (command === "report") {
    const flags = options(rest, [
      "--input",
      "--out",
      "--reviews",
      "--models",
      "--reruns",
      "--out-json",
    ]);
    const input = flags.get("--input");
    if (!input) throw new Error("Provide --input pointing to report.json.");
    const runPaths = flags.get("--reruns")?.split(",") ?? [];
    const [base, ...reruns] = await Promise.all([input, ...runPaths].map(readSummaryRun));
    const run = reruns.length ? combineReportRuns(base, reruns) : base;
    const reviewPath = flags.get("--reviews");
    const reviews = reviewPath
      ? readReviews(JSON.parse(await Deno.readTextFile(reviewPath)), run)
      : undefined;
    const modelIds = flags.get("--models")?.split(",");
    const selected = modelIds ? new Set(modelIds) : undefined;
    const report = selected
      ? {
        ...run,
        models: run.models.filter((model) => selected.has(model.id)),
        cases: run.cases.filter((row) => selected.has(row.modelId)),
      }
      : run;
    if (
      selected && (selected.size !== modelIds?.length || report.models.length !== selected.size)
    ) {
      throw new Error("Unknown or duplicate model ID in this saved report.");
    }
    const path = flags.get("--out") ?? join(dirname(input), "report.rebuilt.html");
    const jsonPath = flags.get("--out-json");
    if (jsonPath) await writePrivate(jsonPath, JSON.stringify(report, null, 2) + "\n");
    await writePrivate(path, renderReport(report, reviews));
    console.log(`Report saved to ${path}`);
    return;
  }
  if (command === "faithfulness-report") {
    const flags = options(rest, ["--input", "--out"]);
    const input = flags.get("--input");
    if (!input) {
      throw new Error("Provide --input pointing to a private faithfulness responses.json.");
    }
    const value = JSON.parse(await Deno.readTextFile(input));
    const path = flags.get("--out") ?? join(dirname(input), "faithfulness-report.html");
    await writePrivate(path, renderFaithfulnessReport(value), true);
    console.log(`Faithfulness report saved to ${path}`);
    return;
  }
  if (command === "faithfulness-run") {
    const flags = options(rest, ["--dataset", "--out-dir", "--models", "--split"]);
    const loaded = await readDataset(
      JSON.parse(await Deno.readTextFile(flags.get("--dataset") ?? ".clipfeed-eval/dataset.json")),
    );
    const split = flags.get("--split");
    if (split && !["pilot", "development", "holdout"].includes(split)) {
      throw new Error("Unknown dataset split.");
    }
    const dataset = {
      ...loaded,
      articles: loaded.articles.filter((article) =>
        (split ? article.split === split : article.split !== "holdout") &&
        article.claims.length > 0
      ),
    };
    if (!dataset.articles.length) throw new Error("No labeled articles in the selected split.");
    const modelIds = flags.get("--models")?.split(",") ??
      faithfulnessModels.map((model) => model.id);
    const run = await runFaithfulnessEval(
      { ...access(), gateway: env("CF_AI_GATEWAY_ID") },
      dataset,
      modelIds,
    );
    const outDir = flags.get("--out-dir") ??
      join(".clipfeed-eval", `faithfulness-${new Date().toISOString().replaceAll(":", "-")}`);
    await Deno.mkdir(outDir, { recursive: true, mode: 0o700 });
    const responsePath = join(outDir, "responses.json");
    await writePrivate(responsePath, JSON.stringify(run, null, 2) + "\n");
    const htmlPath = join(outDir, "faithfulness-report.html");
    await writePrivate(htmlPath, renderFaithfulnessReport(run));
    if (
      run.cases.every((row) =>
        row.attempts.every((attempt) => attempt.http !== 200 || !attempt.data)
      )
    ) {
      Deno.exitCode = 1;
      console.error(`No usable model responses. Report saved to ${htmlPath}`);
    } else {
      console.log(`Faithfulness report saved to ${htmlPath}`);
    }
    return;
  }
  if (command === "faithfulness-shadow") {
    const flags = options(rest, ["--size", "--days", "--out-dir"]);
    const size = Number(flags.get("--size") ?? "10");
    const days = Number(flags.get("--days") ?? "30");
    const dataset = await sampleFaithfulnessShadow(
      { ...access(), gateway: env("CF_AI_GATEWAY_ID") },
      env("CLIPFEED_D1_ID"),
      size,
      days,
    );
    const gateway = { ...access(), gateway: env("CF_AI_GATEWAY_ID") };
    const run = await runFaithfulnessShadow(gateway, dataset);
    const outDir = flags.get("--out-dir") ??
      join(
        ".clipfeed-eval",
        `faithfulness-shadow-${new Date().toISOString().replaceAll(":", "-")}`,
      );
    await Deno.mkdir(outDir, { recursive: true, mode: 0o700 });
    await writePrivate(join(outDir, "responses.json"), JSON.stringify(run, null, 2) + "\n");
    const htmlPath = join(outDir, "faithfulness-shadow-report.html");
    await writePrivate(htmlPath, renderFaithfulnessShadowReport(run));
    if (run.results.every((result) => result.error)) {
      Deno.exitCode = 1;
      console.error(`All shadow inference requests failed. Report saved to ${htmlPath}`);
    } else {
      console.log(
        `Shadow replay completed for ${dataset.articles.length} recent D1 articles. Report saved to ${htmlPath}`,
      );
    }
    return;
  }
  if (command === "faithfulness-shadow-report") {
    const flags = options(rest, ["--input", "--out"]);
    const input = flags.get("--input");
    if (!input) throw new Error("Provide --input pointing to a private shadow responses.json.");
    const value = JSON.parse(await Deno.readTextFile(input));
    const path = flags.get("--out") ?? join(dirname(input), "faithfulness-shadow-report.html");
    await writePrivate(path, renderFaithfulnessShadowReport(value), true);
    console.log(`Shadow report saved to ${path}`);
    return;
  }
  if (command === undefined || command === "--help") {
    console.log(
      "deno task eval:models sample [--size 5] [--out path] [--recent-days 7] [--exclude path,path]\n" +
        "deno task eval:models summary-replay --dataset path [--out-dir directory]\n" +
        "deno task eval:models ranker-sample [--out .clipfeed-eval/ranker-dataset.json]\n" +
        "deno task eval:models ranker-run [--dataset path] [--out-dir directory]\n" +
        "deno task eval:models ranker-review [--dataset path] [--out path]\n" +
        "deno task eval:models ranker-report --input path/to/report.json [--reviews path] [--out path]\n" +
        "deno task eval:models run [--dataset path] [--out-dir directory] [--languages ru,en] [--split pilot] [--models id,id]\n" +
        "deno task eval:models report --input path/to/report.json [--reruns path,path] [--reviews path] [--models id,id] [--out-json path] [--out path]\n" +
        "deno task eval:models faithfulness-run [--dataset path] [--split pilot] [--models id,id] [--out-dir directory]\n" +
        "deno task eval:models faithfulness-shadow [--size 10] [--days 30] [--out-dir directory]\n" +
        "deno task eval:models faithfulness-shadow-report --input path/to/responses.json [--out path]\n" +
        "deno task eval:models faithfulness-report --input path/to/responses.json [--out path]",
    );
    return;
  }
  throw new Error("Unknown command. Use --help for usage.");
}

if (import.meta.main) {
  try {
    await main(Deno.args);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Model evaluation failed.");
    Deno.exitCode = 1;
  }
}
