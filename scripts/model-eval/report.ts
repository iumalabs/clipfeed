import { object } from "./dataset.ts";
import type { EvalCase, EvalRun, Language } from "./run.ts";

interface Review {
  articleId: string;
  modelId: string;
  language: Language;
  coveredFactIndices: number[];
  errors: string[];
}

function caseKey(row: Pick<EvalCase, "articleId" | "modelId" | "language">): string {
  return JSON.stringify([row.articleId, row.modelId, row.language]);
}

export function combineReportRuns(base: EvalRun, reruns: EvalRun[]): EvalRun {
  const models = new Map(base.models.map((model) => [model.id, model]));
  const cases = new Map(base.cases.map((row) => [caseKey(row), row]));
  const modelRunDates = { ...base.modelRunDates };
  const replaced = new Set<string>();
  for (const run of reruns) {
    if (
      run.promptSha256 !== base.promptSha256 || run.tokenBudget !== base.tokenBudget ||
      run.maxInputChars !== base.maxInputChars || run.mode !== base.mode ||
      run.requestTimeoutMs !== base.requestTimeoutMs ||
      JSON.stringify(run.dataset) !== JSON.stringify(base.dataset)
    ) {
      throw new Error("Reruns must use the same dataset snapshot and prompt settings.");
    }
    const routes = new Set(run.models.map((model) => model.id));
    const expected = new Set(
      base.cases.filter((row) => routes.has(row.modelId)).map(caseKey),
    );
    const actual = new Set(run.cases.map(caseKey));
    if (
      !routes.size || routes.size !== run.models.length || actual.size !== run.cases.length ||
      !expected.size || actual.size !== expected.size || ![...actual].every((key) =>
        expected.has(key)
      )
    ) {
      throw new Error(
        "A rerun must replace all cases for its models on the same articles and languages.",
      );
    }
    for (const model of run.models) {
      if (!models.has(model.id) || replaced.has(model.id)) {
        throw new Error("Each rerun model must appear in the original report and only one rerun.");
      }
      replaced.add(model.id);
      models.set(model.id, model);
      modelRunDates[model.id] = run.modelRunDates?.[model.id] ?? run.createdAt;
    }
    for (const row of run.cases) cases.set(caseKey(row), row);
  }
  return { ...base, models: [...models.values()], cases: [...cases.values()], modelRunDates };
}

export function readReviews(value: unknown, run: EvalRun): Map<string, Review> {
  if (!Array.isArray(value)) throw new Error("Reviews must be an array.");
  const reviews = new Map<string, Review>();
  const cases = new Map(run.cases.map((row) => [caseKey(row), row]));
  const factCounts = new Map(
    run.dataset.articles.map((article) => [article.id, article.requiredFacts.length]),
  );
  for (const entry of value) {
    const row = object(entry);
    const key = caseKey(row as unknown as Review);
    const item = cases.get(key);
    const count = item ? factCounts.get(item.articleId) ?? 0 : 0;
    if (
      !item?.attempts.at(-1)?.summary || reviews.has(key) ||
      !Array.isArray(row.coveredFactIndices) ||
      !row.coveredFactIndices.every((index) =>
        Number.isInteger(index) && index >= 0 && index < count
      ) ||
      new Set(row.coveredFactIndices).size !== row.coveredFactIndices.length ||
      !Array.isArray(row.errors) || !row.errors.every((error) =>
        typeof error === "string" && error.trim()
      )
    ) {
      throw new Error("Review has an invalid case, duplicate review, or invalid fact index.");
    }
    reviews.set(key, entry as Review);
  }
  return reviews;
}

function escape(value: string | number): string {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function status(row: EvalCase): "passed" | "retried" | "invalid" | "error" {
  if (row.attempts[0]?.summary) return "passed";
  if (row.attempts.at(-1)?.summary) return "retried";
  return row.attempts.at(-1)?.error ? "error" : "invalid";
}

const statusLabel = {
  passed: "Passed",
  retried: "Passed after retry",
  invalid: "Validation failed",
  error: "Request error",
};

function totalCost(row: EvalCase): number | null {
  const costs = row.attempts.map((attempt) => attempt.reply?.estimatedUsd);
  return costs.every((cost) => typeof cost === "number")
    ? costs.reduce((sum, cost) => sum + cost, 0)
    : null;
}

function usd(value: number | null): string {
  return value === null ? "—" : `$${value.toFixed(4)}`;
}

function stats(rows: EvalCase[], reviews: Map<string, Review>, factCounts: Map<string, number>) {
  const accepted = rows.filter((row) => row.attempts.at(-1)?.summary).length;
  const firstPass = rows.filter((row) => row.attempts[0]?.summary).length;
  const cost = rows.map(totalCost);
  const assessments = rows.flatMap((row) => reviews.get(caseKey(row)) ?? []);
  const durations = rows.map((row) =>
    row.attempts.reduce((sum, attempt) => sum + attempt.elapsedMs, 0)
  )
    .sort((a, b) => a - b);
  const middle = Math.floor(durations.length / 2);
  const factCount = assessments.reduce(
    (sum, entry) => sum + (factCounts.get(entry.articleId) ?? 0),
    0,
  );
  return {
    firstPass,
    accepted,
    errors: rows.filter((row) => status(row) === "error").length,
    medianSeconds: durations.length
      ? (durations[middle] + durations[Math.floor((durations.length - 1) / 2)]) / 2000
      : null,
    checked: assessments.length,
    covered: factCount
      ? assessments.reduce((sum, entry) => sum + entry.coveredFactIndices.length, 0) +
        `/${factCount}`
      : "—",
    factErrors: assessments.length
      ? assessments.reduce((sum, entry) => sum + entry.errors.length, 0)
      : "—",
    costPerAccepted: accepted && cost.every((item) => item !== null)
      ? cost.reduce((a, b) => a + b, 0) / accepted
      : null,
  };
}

export function renderReport(run: EvalRun, reviews = new Map<string, Review>()): string {
  const modelNames = new Map(run.models.map((model) => [model.id, model.name]));
  const factCounts = new Map(
    run.dataset.articles.map((article) => [article.id, article.requiredFacts.length]),
  );
  const languages = [...new Set(run.cases.map((row) => row.language))];
  const sections = languages.map((language) => {
    const inLanguage = run.cases.filter((row) => row.language === language);
    const baselineId = "anthropic/claude-haiku-5.5";
    const baseline = inLanguage.filter((row) => row.modelId === baselineId);
    const baselineAccepted = stats(baseline, reviews, factCounts).accepted;
    const rows = run.models.map((model) => {
      const entries = inLanguage.filter((row) => row.modelId === model.id);
      const item = stats(entries, reviews, factCounts);
      const delta = item.accepted - baselineAccepted;
      return `<tr><th scope="row">${
        escape(model.name)
      }</th><td>${entries.length}</td><td>${item.firstPass}</td><td>${item.accepted}</td><td>${
        baseline.length && model.id !== baselineId ? (delta > 0 ? "+" : "") + delta : "—"
      }</td><td>${item.errors}</td><td>${
        item.accepted ? `${item.checked}/${item.accepted}` : "—"
      }</td><td>${item.covered}</td><td>${item.factErrors}</td><td>${
        item.medianSeconds?.toFixed(1) ?? "—"
      }</td><td>${usd(item.costPerAccepted)}</td></tr>`;
    }).join("");
    return `<h3>${
      language === "ru" ? "Russian summaries" : "English summaries"
    }</h3><div class="scroll"><table><thead><tr><th>Model</th><th>Cases</th><th>First pass</th><th>Valid</th><th>Δ vs. Haiku 5.5</th><th>Request failures</th><th>Reviewed / Valid</th><th>Facts</th><th>Fact errors</th><th>Median, s</th><th>Cost per valid summary</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }).join("");
  const articles = run.dataset.articles.map((article, index) => {
    const cards = run.cases.filter((row) => row.articleId === article.id).map((row) => {
      const last = row.attempts.at(-1);
      const review = reviews.get(caseKey(row));
      const summary = last?.summary;
      const output = summary
        ? `<h4>${escape(summary.title)}</h4><p>${escape(summary.tldr)}</p>${
          summary.body.map((p) => `<p>${escape(p)}</p>`).join("")
        }<ul>${summary.bullets.map((p) => `<li>${escape(p)}</li>`).join("")}</ul>`
        : "";
      const details = row.attempts.map((attempt, index) => {
        const tokens =
          attempt.reply && attempt.reply.inputTokens !== null && attempt.reply.outputTokens !== null
            ? ` · ${attempt.reply.inputTokens} / ${attempt.reply.outputTokens} tokens`
            : "";
        return `<details><summary>Attempt ${index + 1} · ${
          (attempt.elapsedMs / 1000).toFixed(1)
        } s${tokens}</summary>${
          attempt.reply?.returnedModel ? `<p>${escape(attempt.reply.returnedModel)}</p>` : ""
        }${attempt.error ? `<p>${escape(attempt.error)}</p>` : ""}${
          attempt.violations?.map((v) => `<p>${escape(v)}</p>`).join("") ?? ""
        }${attempt.reply?.text ? `<pre>${escape(attempt.reply.text)}</pre>` : ""}</details>`;
      }).join("");
      const assessment = review
        ? `<p>Facts: ${review.coveredFactIndices.length}/${article.requiredFacts.length}${
          review.errors.length ? ` · ${review.errors.map(escape).join(" · ")}` : ""
        }</p>`
        : "";
      const result = status(row);
      return `<section class="card" data-case data-model="${
        escape(row.modelId)
      }" data-language="${row.language}" data-status="${result}"><h3>${
        escape(modelNames.get(row.modelId) ?? row.modelId)
      } <small>${row.language.toUpperCase()}</small></h3><p class="status ${result}">${
        statusLabel[result]
      } · ${usd(totalCost(row))}</p>${output}${assessment}${details}</section>`;
    }).join("");
    return `<article id="article-${index + 1}"><h2>${escape(article.title)}</h2><p class="muted">${
      escape(article.source ?? "Source not specified")
    } · ${escape(article.id)} · ${
      escape(article.split)
    }</p><details><summary>Source text and reference facts</summary>${
      article.requiredFacts.length
        ? `<ol>${article.requiredFacts.map((fact) => `<li>${escape(fact)}</li>`).join("")}</ol>`
        : "<p>Reference facts have not been labeled yet.</p>"
    }<pre>${escape(article.text)}</pre></details><div class="cards">${cards}</div></article>`;
  }).join("");
  const modelOptions = run.models.map((model) =>
    `<option value="${escape(model.id)}">${escape(model.name)}</option>`
  ).join("");
  const resultOptions = Object.entries(statusLabel).map(([key, label]) =>
    `<option value="${key}">${label}</option>`
  ).join("");
  const articleLinks = run.dataset.articles.map((article, index) =>
    `<li><a href="#article-${index + 1}">${escape(article.title)}</a></li>`
  ).join("");
  const requestParameters = run.models.map((model) =>
    `<li>${escape(model.id)} · ${escape(model.provider)} · ${escape(model.protocol)} · ${
      escape(run.modelRunDates?.[model.id] ?? run.createdAt)
    }${model.options ? ` · ${escape(JSON.stringify(model.options))}` : ""}</li>`
  ).join("");
  const replayScope = run.mode === "recent-summary-replay"
    ? `<p>Read-only replay of recent D1 articles added since ${
      escape(run.dataset.recentSince ?? "the recorded sample cutoff")
    }. Both models use the strict Russian summary profile and the same validation retry.</p>`
    : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>ClipFeed · Model comparison</title><style>
:root{color-scheme:light dark;--border:color-mix(in srgb,CanvasText 20%,Canvas);--muted:color-mix(in srgb,CanvasText 68%,Canvas)}
body{margin:0;background:Canvas;color:CanvasText;font:1rem/1.55 system-ui,sans-serif}main{max-width:82rem;margin:auto;padding:clamp(1rem,4vw,3.5rem)}h1,h2,h3,h4{line-height:1.2}h1{font-size:clamp(2rem,5vw,3.5rem);margin:.1em 0}.muted,small{color:var(--muted)}nav{margin:1.5rem 0}nav a{margin-right:1rem}.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums;text-align:left}th,td{padding:.65rem;border-bottom:1px solid var(--border);white-space:nowrap}article{border-top:1px solid var(--border);padding:1.4rem 0}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,22rem),1fr));gap:1rem;margin-top:1rem}.card{min-width:0;padding:1rem;border:1px solid var(--border);border-radius:.65rem}.card h3{margin:0}.status{font-weight:600}details{margin:.6rem 0}summary{cursor:pointer;font-weight:600}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;max-height:28rem;overflow:auto;padding:.8rem;background:color-mix(in srgb,CanvasText 6%,Canvas)}form{display:flex;flex-wrap:wrap;gap:1rem;margin:1rem 0}label{display:grid;gap:.2rem}select{font:inherit;padding:.35rem}[hidden]{display:none!important}
</style></head><body><main><header><h1>ClipFeed model comparison</h1><p class="muted">${
    escape(run.dataset.version)
  } · ${run.dataset.articles.length} articles · ${escape(run.createdAt)}</p>${replayScope}</header>
<nav aria-label="Report sections"><a href="#comparison">Comparison</a><a href="#cases">Articles</a><a href="#run">Run details</a></nav>
<section id="comparison"><h2>Results by model</h2>${sections}<p class="muted">Fact coverage and factual errors are measured only on reviewed summaries. Cost is estimated from standard rates and tokens across all attempts. A dash indicates unavailable data.</p></section>
<section id="cases"><h2>Article review</h2><details><summary>Article list</summary><ol>${articleLinks}</ol></details><form id="filters"><label>Model<select name="model"><option value="">All</option>${modelOptions}</select></label><label>Language<select name="language"><option value="">All</option><option value="ru">RU</option><option value="en">EN</option></select></label><label>Result<select name="status"><option value="">All</option>${resultOptions}</select></label></form><p id="empty" hidden>No cases match these filters.</p>${articles}</section>
<section id="run"><h2>Run details</h2><dl><dt>Prompt hash</dt><dd>${
    escape(run.promptSha256)
  }</dd><dt>Maximum tokens per attempt</dt><dd>${run.tokenBudget}</dd><dt>Total input limit</dt><dd>${run.maxInputChars} characters · applied to ${run.inputCapAppliedTo} articles</dd>${
    run.requestTimeoutMs ? `<dt>Request timeout</dt><dd>${run.requestTimeoutMs / 1000} s</dd>` : ""
  }</dl><h3>Model routes</h3><ul>${requestParameters}</ul></section>
</main><script>
const form=document.querySelector('#filters');form.addEventListener('submit',event=>event.preventDefault());form.addEventListener('change',()=>{const state=new FormData(form);let visible=0;for(const article of document.querySelectorAll('article')){let matches=0;for(const card of article.querySelectorAll('[data-case]')){card.hidden=['model','language','status'].some(key=>state.get(key)&&state.get(key)!==card.dataset[key]);if(!card.hidden)matches++;}article.hidden=matches===0;visible+=matches;}document.querySelector('#empty').hidden=visible>0;});
</script></body></html>`;
}
