import type { RankerDataset } from "./ranker-dataset.ts";
import type { RankerRun } from "./ranker-run.ts";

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

function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

function mergeReviews(dataset: RankerDataset, value: unknown): RankerDataset {
  if (!value || typeof value !== "object") return dataset;
  const file = value as {
    datasetVersion?: unknown;
    reviews?: Record<string, unknown>;
  };
  if (file.datasetVersion !== dataset.version || !file.reviews) return dataset;
  const candidates = dataset.candidates.map((candidate) => {
    const review = file.reviews?.[candidate.id];
    if (!review || typeof review !== "object") return candidate;
    const data = review as Record<string, unknown>;
    const relevance = ["relevant", "not_relevant", "uncertain"].includes(String(data.relevance))
      ? data.relevance as "relevant" | "not_relevant" | "uncertain"
      : candidate.relevance;
    const topic = typeof data.topic === "string" && dataset.topicVocabulary.includes(data.topic)
      ? data.topic
      : candidate.topic;
    return {
      ...candidate,
      relevance,
      topic,
      reviewNotes: typeof data.reviewNotes === "string" ? data.reviewNotes : candidate.reviewNotes,
    };
  });
  return { ...dataset, candidates };
}

export function renderRankerReport(raw: unknown, reviews?: unknown): string {
  const run = raw as RankerRun;
  const dataset = mergeReviews(run.dataset, reviews);
  const results = run.models.map((model) => ({
    id: model.id,
    name: model.name,
    kind: model.kind,
    http: model.http,
    attempts: model.attempts,
    elapsedMs: model.elapsedMs,
    estimatedUsd: model.estimatedUsd,
    estimatedCostMethod: model.estimatedCostMethod,
    selectedIds: model.selectedIds,
    ranked: model.ranked,
    composition: model.composition,
    error: model.error,
  }));
  const modelColumns = results.map((model) =>
    `<th>${escape(model.name)}<br><small>${model.elapsedMs} ms · ${
      model.estimatedUsd === null ? "cost n/a" : `$${model.estimatedUsd.toFixed(5)}`
    }</small></th>`
  ).join("");
  const topicOptions = dataset.topicVocabulary.map((topic) =>
    `<option value="${escape(topic)}">${escape(topic)}</option>`
  ).join("");
  const rows = dataset.candidates.map((candidate) => {
    const selectedBy = results.map((model) => model.selectedIds.includes(candidate.id));
    const relevance = candidate.relevance ?? "";
    const topic = candidate.topic ?? "";
    return `<tr data-id="${escape(candidate.id)}">
<td><a href="${escape(candidate.url)}" target="_blank" rel="noreferrer">${
      escape(candidate.title)
    }</a><small>${escape(candidate.id)} · ${escape(candidate.discoverySource)}</small><p>${
      escape(candidate.snippet)
    }</p></td>
${
      selectedBy.map((selected, index) =>
        `<td data-model="${escape(results[index].id)}" class="pick ${selected ? "yes" : "no"}">${
          selected ? "Selected" : "—"
        }</td>`
      ).join("")
    }
<td><select data-review="relevance"><option value="">Unreviewed</option><option value="relevant" ${
      relevance === "relevant" ? "selected" : ""
    }>Relevant</option><option value="not_relevant" ${
      relevance === "not_relevant" ? "selected" : ""
    }>Not relevant</option><option value="uncertain" ${
      relevance === "uncertain" ? "selected" : ""
    }>Uncertain</option></select></td>
<td><select data-review="topic"><option value="">Unreviewed</option>${
      topicOptions.replaceAll(`value="${escape(topic)}"`, `value="${escape(topic)}" selected`)
    }</select></td>
<td><input data-review="reviewNotes" value="${
      escape(candidate.reviewNotes ?? "")
    }" aria-label="Review notes"></td>
</tr>`;
  }).join("\n");
  const data = scriptJson({
    datasetVersion: dataset.version,
    models: results,
    candidates: dataset.candidates.map((candidate) => ({
      id: candidate.id,
      relevance: candidate.relevance,
      topic: candidate.topic,
      reviewNotes: candidate.reviewNotes,
    })),
  });

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>ClipFeed ranker evaluation</title><style>
:root{color-scheme:light dark;font:15px/1.5 system-ui,sans-serif}body{margin:0;background:#f4f6f9;color:#18212f}main{max-width:1500px;margin:auto;padding:24px}h1,h2{line-height:1.2}.muted,small{color:#627084}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}.card{background:white;border:1px solid #d8dee8;border-radius:12px;padding:16px}.metrics{font-size:13px}.actions{position:sticky;top:0;padding:12px;background:#f4f6f9eF;display:flex;gap:10px;z-index:2}button{border:0;border-radius:8px;background:#2459d3;color:white;padding:10px 14px;cursor:pointer}button.secondary{background:#566273}table{width:100%;border-collapse:collapse;background:white}th,td{padding:10px;border-bottom:1px solid #e1e5ec;text-align:left;vertical-align:top}th{position:sticky;top:58px;background:#eaf0fa;z-index:1}td:first-child{min-width:310px;max-width:520px}td p{margin:.4em 0;font-size:13px;color:#536176}td small{display:block}select,input{max-width:160px;padding:6px}.pick.yes{font-weight:700;color:#087443}.pick.no{color:#a6adba}.table-wrap{overflow:auto}.pill{display:inline-block;background:#eaf0fa;padding:2px 8px;border-radius:999px;margin:2px;font-size:12px}@media(prefers-color-scheme:dark){body{background:#101720;color:#e6ebf2}.card,table{background:#192330;border-color:#324052}th{background:#233248}.actions{background:#101720eF}.muted,small{color:#a8b4c5}td p{color:#bbc5d2}}
</style></head><body><main>
<h1>ClipFeed ranker evaluation</h1>
<p class="muted">Dataset ${
    escape(dataset.version)
  } · ${dataset.candidates.length} candidates · ${dataset.pickCount} picks · sampled ${
    escape(dataset.sampledAt)
  }</p>
<p><strong>Input limitation:</strong> this source snapshot has not passed through production D1, blocklist, robots, title/Jaccard, or semantic-dedup filters. It is for ranking preference comparison only.</p>
<div class="cards">${
    results.map((model) =>
      `<section class="card"><h2>${escape(model.name)}</h2><div>${model.elapsedMs} ms · ${
        model.estimatedUsd === null
          ? "cost unavailable"
          : `$${model.estimatedUsd.toFixed(5)} estimated`
      }</div><p>${model.selectedIds.length} selected · ${model.attempts} attempt(s) · HTTP ${
        model.http || "request failed"
      }</p>${model.error ? `<p>${escape(model.error)}</p>` : ""}<p>${
        model.selectedIds.map((id) => `<span class="pill">${escape(id)}</span>`).join("")
      }</p><small>${escape(model.estimatedCostMethod)}</small></section>`
    ).join("")
  }</div>
<section class="card metrics"><h2>Reviewed-label metrics</h2><p id="metrics">Label candidates below to calculate precision, recall, and topic agreement. Labels are saved in this browser until exported.</p><div id="agreements"></div></section>
<section><h2>Candidate review and selections</h2><div class="actions"><button id="export">Export review JSON</button><button class="secondary" id="clear">Clear browser labels</button><span id="save-state" class="muted"></span></div><div class="table-wrap"><table><thead><tr><th>Candidate</th>${modelColumns}<th>Relevance</th><th>Topic</th><th>Notes</th></tr></thead><tbody>${rows}</tbody></table></div></section>
<details><summary>Evaluation scope and limitations</summary><ul>${
    dataset.limitations.map((line) => `<li>${escape(line)}</li>`).join("")
  }<li>Haiku 5.5 is the reference ranker and uses the production prompt and deterministic source/topic/diversity selection rules. The same selection rules are applied to Clef decisions.</li><li>Candidate relevance and topic labels are reviewer-provided. They do not enter model prompts.</li></ul></details>
</main><script>
const report=${data};const key='clipfeed-ranker-review:'+report.datasetVersion;const rows=[...document.querySelectorAll('tbody tr')];let reviews={};try{reviews=JSON.parse(localStorage.getItem(key)||'{}')}catch{}
for(const row of rows){const id=row.dataset.id;const current=reviews[id]||report.candidates.find(c=>c.id===id)||{};for(const control of row.querySelectorAll('[data-review]')){control.value=current[control.dataset.review]||'';control.addEventListener('input',save);control.addEventListener('change',save)}}
function save(){reviews={};for(const row of rows){const entry={};for(const control of row.querySelectorAll('[data-review]'))entry[control.dataset.review]=control.value||null;reviews[row.dataset.id]=entry}localStorage.setItem(key,JSON.stringify(reviews));document.querySelector('#save-state').textContent='Saved in this browser';metrics()}
function metrics(){const reviewed=rows.filter(r=>['relevant','not_relevant'].includes(reviews[r.dataset.id]?.relevance));const relevant=reviewed.filter(r=>reviews[r.dataset.id].relevance==='relevant');const out=[];for(const model of report.models){const selected=new Set(model.selectedIds);const chosen=reviewed.filter(r=>selected.has(r.dataset.id));const truePos=chosen.filter(r=>reviews[r.dataset.id].relevance==='relevant').length;const precision=chosen.length?Math.round(100*truePos/chosen.length):null;const recall=relevant.length?Math.round(100*truePos/relevant.length):null;const rankTopics=new Map(model.ranked.map(item=>[item.id,item.topic]));const topicRows=chosen.filter(r=>reviews[r.dataset.id].topic);const topicCorrect=topicRows.filter(r=>rankTopics.get(r.dataset.id)===reviews[r.dataset.id].topic).length;out.push('<div><strong>'+model.name+'</strong>: '+truePos+'/'+chosen.length+' selected relevant (precision '+(precision===null?'n/a':precision+'%')+'; recall '+(recall===null?'n/a':recall+'%')); topic match '+topicCorrect+'/'+topicRows.length+'</div>')}document.querySelector('#metrics').innerHTML=reviewed.length+' candidates reviewed; '+relevant.length+' marked relevant.<br>'+out.join('')}
document.querySelector('#export').onclick=()=>{save();const blob=new Blob([JSON.stringify({version:1,datasetVersion:report.datasetVersion,reviews},null,2)+'\\n'],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='ranker-reviews-'+report.datasetVersion+'.json';a.click();URL.revokeObjectURL(a.href)};
document.querySelector('#clear').onclick=()=>{localStorage.removeItem(key);reviews={};for(const control of document.querySelectorAll('[data-review]'))control.value='';document.querySelector('#save-state').textContent='Browser labels cleared';metrics()};metrics();
</script></body></html>`;
}
