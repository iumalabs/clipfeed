import { type RankerDataset, validateRankerDataset } from "./ranker-dataset.ts";
import type { RankerModelResult } from "./ranker-run.ts";

function escape(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (char) =>
    ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[char]!);
}

function page(title: string, dataset: RankerDataset, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><style>
:root{color-scheme:light dark;font:15px/1.5 system-ui,sans-serif}main{max-width:1400px;margin:auto;padding:24px}
table{width:100%;border-collapse:collapse}th,td{padding:8px;border-bottom:1px solid gray;text-align:left;vertical-align:top}
td:first-child{min-width:280px;max-width:520px}td p{margin:.4em 0}small{display:block}
.table-wrap{overflow:auto}button,select,input{padding:6px}.actions{display:flex;gap:12px;align-items:center}
</style></head><body><main>
<h1>${title}</h1>
<p>Dataset ${
    escape(dataset.version)
  } · ${dataset.candidates.length} candidates · ${dataset.pickCount} target picks · sampled ${
    escape(dataset.sampledAt)
  }</p>
<p>Interests: ${escape(dataset.interests)}</p>
${body}
<details><summary>Evaluation scope and limitations</summary><ul>${
    dataset.limitations.map((line) => `<li>${escape(line)}</li>`).join("")
  }</ul></details></main></body></html>`;
}

function candidateCell(candidate: RankerDataset["candidates"][number]): string {
  const title = escape(candidate.title);
  const link = /^https?:\/\//i.test(candidate.url)
    ? `<a href="${escape(candidate.url)}" target="_blank" rel="noreferrer">${title}</a>`
    : title;
  return `<td>${link}<small>${escape(candidate.id)} · ${
    escape(candidate.discoverySource)
  }</small><p>${escape(candidate.snippet)}</p></td>`;
}

export function renderRankerReview(raw: unknown): string {
  const dataset = validateRankerDataset(raw);
  const topicOptions = dataset.topicVocabulary.map((topic) =>
    `<option value="${escape(topic)}">${escape(topic)}</option>`
  ).join("");
  const rows = dataset.candidates.map((candidate) =>
    `<tr data-id="${escape(candidate.id)}">${candidateCell(candidate)}
<td><select data-review="relevance" aria-label="Relevance"><option value="">Unreviewed</option>
<option value="relevant">Relevant</option><option value="not_relevant">Not relevant</option>
<option value="uncertain">Uncertain</option></select></td>
<td><select data-review="topic" aria-label="Topic"><option value="">Unreviewed</option>${topicOptions}</select></td>
<td><input data-review="reviewNotes" aria-label="Review notes"></td></tr>`
  ).join("\n");
  const datasetVersion = JSON.stringify(dataset.version).replace(/</g, "\\u003c");
  return page(
    "ClipFeed ranker review",
    dataset,
    `<p>Label each candidate against the stated interests, using the title, snippet and linked source.
Choose a topic for relevant stories and use “Uncertain” when the available evidence is insufficient.
This file contains no model results. Export labels before opening the comparison report.</p>
<div class="actions"><button id="export">Export review JSON</button>
<span id="save-state" role="status"></span></div>
<div class="table-wrap"><table><thead><tr><th>Candidate</th><th>Relevance</th><th>Topic</th><th>Notes</th>
</tr></thead><tbody>${rows}</tbody></table></div>
<script>
const datasetVersion = ${datasetVersion};
const key = "clipfeed-ranker-review:" + datasetVersion;
const rows = [...document.querySelectorAll("tbody tr")];
const status = document.querySelector("#save-state");
function collect() {
  return Object.fromEntries(rows.map((row) => [
    row.dataset.id,
    Object.fromEntries([...row.querySelectorAll("[data-review]")].map((control) => [
      control.dataset.review, control.value || null,
    ])),
  ]));
}
let saved = {};
try { saved = JSON.parse(localStorage.getItem(key) || "{}") || {}; } catch {}
for (const row of rows) {
  for (const control of row.querySelectorAll("[data-review]")) {
    control.value = saved[row.dataset.id]?.[control.dataset.review] || "";
  }
}
document.querySelector("tbody").addEventListener("change", () => {
  try {
    localStorage.setItem(key, JSON.stringify(collect()));
    status.textContent = "Saved in this browser.";
  } catch {
    status.textContent = "Browser storage unavailable. Export before leaving this page.";
  }
});
document.querySelector("#export").onclick = () => {
  const blob = new Blob([JSON.stringify({ version: 1, datasetVersion, reviews: collect() }, null, 2)],
    { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "ranker-reviews-" + datasetVersion + ".json";
  link.click();
  URL.revokeObjectURL(link.href);
};
</script>`,
  );
}

function reviewedDataset(dataset: RankerDataset, reviews: unknown): RankerDataset {
  if (reviews === undefined) return dataset;
  const file = reviews as {
    version?: unknown;
    datasetVersion?: unknown;
    reviews?: Record<string, Partial<RankerDataset["candidates"][number]>>;
  } | null;
  if (
    file?.version !== 1 || file.datasetVersion !== dataset.version || !file.reviews ||
    typeof file.reviews !== "object" || Array.isArray(file.reviews)
  ) {
    throw new Error("Ranker reviews must be a version 1 export for this dataset.");
  }
  const labels = file.reviews;
  return validateRankerDataset({
    ...dataset,
    candidates: dataset.candidates.map((candidate) => {
      const review = Object.hasOwn(labels, candidate.id) ? labels[candidate.id] : null;
      return review
        ? {
          ...candidate,
          relevance: review.relevance ?? null,
          topic: review.topic ?? null,
          reviewNotes: review.reviewNotes ?? null,
        }
        : candidate;
    }),
  });
}

function modelsForReport(version: number, models: RankerModelResult[]): RankerModelResult[] {
  if (version === 2) return models;
  // V1 counted one attempt per Clef model and sometimes stored fallback picks under Haiku.
  return models.flatMap((model) => {
    if (model.kind === "decision-ranker") return [{ ...model, attempts: null }];
    if (!model.error || model.selectedIds.length === 0) return [model];
    return [
      { ...model, selectedIds: [] },
      {
        ...model,
        id: "deterministic-fallback",
        name: "Deterministic fallback (legacy run)",
        kind: "fallback",
        attempts: 0,
        http: 0,
        elapsedMs: 0,
        estimatedUsd: 0,
        estimatedCostMethod: "No inference. Standalone fallback latency was not recorded.",
        error: null,
      },
    ];
  });
}

function ratio(numerator: number, denominator: number): string {
  return denominator
    ? `${numerator}/${denominator} (${Math.round(100 * numerator / denominator)}%)`
    : "n/a";
}

export function renderRankerReport(raw: unknown, reviews?: unknown): string {
  const run = raw as { version: number; dataset: unknown; models: RankerModelResult[] };
  if ((run?.version !== 1 && run?.version !== 2) || !Array.isArray(run.models)) {
    throw new Error("Expected a version 1 or 2 ranker report.");
  }
  const dataset = reviewedDataset(validateRankerDataset(run.dataset), reviews);
  const results = modelsForReport(run.version, run.models);
  const reviewed = dataset.candidates.filter(({ relevance }) =>
    relevance === "relevant" || relevance === "not_relevant"
  );
  const relevant = reviewed.filter(({ relevance }) => relevance === "relevant");
  const summaries = results.map((model) => {
    const selected = new Set(model.selectedIds);
    const reviewedPicks = reviewed.filter(({ id }) => selected.has(id));
    const hits = relevant.filter(({ id }) => selected.has(id));
    const topics = new Map(model.ranked.map(({ id, topic }) => [id, topic]));
    const comparableTopics = hits.filter(({ id, topic }) => topic && topics.has(id));
    const topicMatches = comparableTopics.filter(({ id, topic }) => topics.get(id) === topic);
    const metadata = model.composition
      ? `<small>Sources: ${escape(JSON.stringify(model.composition.bySource))}<br>Topics: ${
        escape(JSON.stringify(model.composition.byTopic))
      }<br>Quota slots filled: ${escape(JSON.stringify(model.composition.quotaFilled))}</small>`
      : "";
    return `<tr><td><strong>${escape(model.name)}</strong>${
      model.error ? `<small>${escape(model.error)}</small>` : ""
    }${metadata}</td><td>${model.selectedIds.length}</td>
<td>${model.attempts ?? "not recorded"}${
      model.outputBudgets
        ? `<small>Token caps: ${escape(model.outputBudgets.join(", "))}</small>`
        : ""
    }</td>
<td>${run.version === 1 && model.kind === "fallback" ? "n/a" : `${model.elapsedMs} ms`}</td>
<td>${model.estimatedUsd === null ? "n/a" : `$${model.estimatedUsd.toFixed(5)}`}<small>${
      escape(model.estimatedCostMethod)
    }</small></td>
<td>${model.error ? "n/a" : ratio(hits.length, reviewedPicks.length)}</td>
<td>${model.error ? "n/a" : ratio(hits.length, relevant.length)}</td>
<td>${model.error ? "n/a" : ratio(topicMatches.length, comparableTopics.length)}</td></tr>`;
  }).join("\n");
  const resultColumns = results.map((model) => `<th>${escape(model.name)}</th>`).join("");
  const positions = results.map((model) => new Map(model.selectedIds.map((id, i) => [id, i + 1])));
  const rows = dataset.candidates.map((candidate) =>
    `<tr>${candidateCell(candidate)}<td>${escape(candidate.relevance ?? "Unreviewed")}</td><td>${
      escape(candidate.topic)
    }</td><td>${escape(candidate.reviewNotes)}</td>${
      positions.map((picks) => `<td>${picks.get(candidate.id) ?? "—"}</td>`).join("")
    }</tr>`
  ).join("\n");
  return page(
    "ClipFeed ranker evaluation",
    dataset,
    `<p>${reviewed.length}/${dataset.candidates.length} candidates have definitive relevance labels;
${relevant.length} are relevant. Precision and recall cover labeled candidates only.
Topic agreement covers selected relevant candidates with both a gold topic and a predicted topic.</p>
<div class="table-wrap"><table><thead><tr><th>Route</th><th>Picks</th><th>Requests</th><th>Latency</th>
<th>Estimated cost</th><th>Precision</th><th>Recall</th><th>Topic agreement</th></tr></thead>
<tbody>${summaries}</tbody></table></div>
<h2>Selection differences</h2><p>Numbers show final pick order. A dash indicates no pick.</p>
<div class="table-wrap"><table><thead><tr><th>Candidate</th><th>Relevance</th><th>Topic</th><th>Notes</th>
${resultColumns}</tr></thead><tbody>${rows}</tbody></table></div>`,
  );
}
