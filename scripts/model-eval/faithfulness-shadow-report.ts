import type { FaithfulnessShadowRun } from "./faithfulness-shadow.ts";
import { aggregateFaithfulnessVerdict } from "../../packages/api/src/pipeline/faithfulness.ts";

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

function gate(verdicts: Array<string | null>): string {
  if (verdicts.some((verdict) => verdict === null)) return "incomplete";
  return aggregateFaithfulnessVerdict(verdicts.map((verdict, index) => ({
    i: index + 1,
    verdict: verdict as "supported" | "unsupported" | "contradicted",
    evidence: "",
  })));
}

export function renderFaithfulnessShadowReport(raw: unknown): string {
  const run = raw as FaithfulnessShadowRun;
  const articles = run.dataset.articles;
  const models = run.models;
  const stats = models.map((model) => {
    let compared = 0;
    let matches = 0;
    let missing = 0;
    let gateChanges = 0;
    for (const article of articles) {
      const predictions = article.claims.map((claim) =>
        claim.predictions[model.id]?.verdict ?? null
      );
      for (const [index, prediction] of predictions.entries()) {
        if (prediction === null) missing++;
        else {
          compared++;
          if (prediction === article.claims[index].production.verdict) matches++;
        }
      }
      const candidateGate = gate(predictions);
      if (
        candidateGate !== "incomplete" && article.productionGate &&
        candidateGate !== article.productionGate
      ) gateChanges++;
    }
    const calls = run.results.filter((result) => result.id === model.id);
    const latency = calls.length
      ? (calls.reduce((sum, result) => sum + result.elapsedMs, 0) / calls.length / 1000).toFixed(2)
      : "n/a";
    const successful = calls.filter((result) => result.http === 200 && !result.error).length;
    const tokens = calls.reduce((sum, result) => sum + (result.inputTokens ?? 0), 0);
    return '<section class="card"><h2>' + escape(model.name) + '</h2><p class="big">' +
      matches + "/" + compared + " claims match stored production decisions</p><p>" +
      gateChanges + " article gate differences · " + missing + " missing decisions</p><p>" +
      latency + " s mean per article · " + successful + "/" + calls.length +
      " complete calls · " + tokens + " reported input tokens</p></section>";
  }).join("");

  const articleHtml = articles.map((article) => {
    const claims = article.claims.map((claim) => {
      const decisions = models.map((model) => {
        const prediction = claim.predictions[model.id];
        const verdict = prediction?.verdict ?? "no response";
        const mismatch = prediction?.verdict &&
          prediction.verdict !== claim.production.verdict;
        const confidence = typeof prediction?.confidence === "number"
          ? "<small>Confidence " + Math.round(prediction.confidence * 100) + "%</small>"
          : "";
        return '<td class="' + (mismatch ? "mismatch" : "") + '"><strong>' +
          escape(verdict) + "</strong>" + confidence + "</td>";
      }).join("");
      return '<tr><th><span class="pill">' + escape(claim.production.verdict) +
        "</span><p>" + escape(claim.text) +
        "</p><small>Stored Llama evidence: " +
        escape(claim.production.evidence || "not recorded") + "</small></th>" + decisions +
        "</tr>";
    }).join("");
    const calls = models.map((model) => {
      const result = run.results.find((entry) =>
        entry.articleId === article.id && entry.id === model.id
      );
      return '<span class="pill">' + escape(model.name) + ": " +
        (result
          ? result.elapsedMs + " ms · HTTP " + (result.http || "failed") +
            (result.error ? " · " + escape(result.error) : "")
          : "not run") +
        "</span>";
    }).join(" ");
    return "<article><header><h2>" + escape(article.title) + '</h2><p class="muted">' +
      escape(article.source ?? "Unknown source") + " · " +
      escape(article.originalLanguage ?? "unknown language") + " · " + escape(article.addedAt) +
      " · " + escape(article.status) + " · " + escape(article.id) +
      "</p><p>Stored production gate: <strong>" + escape(article.productionGate ?? "unknown") +
      "</strong></p><p>" + calls +
      '</p></header><div class="table-wrap"><table><thead><tr><th>Claim and stored production decision</th>' +
      models.map((model) => "<th>" + escape(model.name) + " shadow decision</th>").join("") +
      "</tr></thead><tbody>" + claims +
      "</tbody></table></div><details><summary>Source article text</summary><pre>" +
      escape(article.text) + "</pre></details></article>";
  }).join("");

  const claimCount = articles.reduce((sum, article) => sum + article.claims.length, 0);
  const alignment = run.dataset.alignment === "unrepaired-complete-claims"
    ? "<p>Replay eligibility requires a complete stored verdict for every saved claim and excludes articles marked as remediated.</p>"
    : "<p><strong>Historical replay:</strong> This dataset predates the claim alignment checks. Treat the metrics as unverified and collect a new sample for comparisons.</p>";
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"><title>ClipFeed · Faithfulness shadow replay</title><style>' +
    ":root{color-scheme:light dark;font:15px/1.5 system-ui,sans-serif;--line:#d8dee8;--muted:#627084}body{margin:0;background:#f4f6f9;color:#18212f}main{max-width:1200px;margin:auto;padding:24px}h1,h2{line-height:1.2}.muted,small{color:var(--muted)}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:12px}.card,article{background:white;border:1px solid var(--line);border-radius:12px;padding:16px;margin:18px 0}.big{font-size:19px;font-weight:700}.table-wrap{overflow:auto}table{width:100%;border-collapse:collapse}th,td{padding:10px;border-bottom:1px solid #e1e5ec;text-align:left;vertical-align:top}td p{margin:.35em 0}td small{display:block}.mismatch{background:#fff0e5;color:#8a3412}.pill{display:inline-block;background:#eaf0fa;padding:2px 8px;border-radius:999px;margin:2px;font-size:12px}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:32rem;overflow:auto;padding:1rem;background:#f1f3f6}details{margin-top:12px}summary{cursor:pointer;font-weight:600}@media(prefers-color-scheme:dark){body{background:#101720;color:#e6ebf2}.card,article{background:#192330;border-color:#324052}th,td{border-color:#324052}.muted,small{color:#a8b4c5}.mismatch{background:#442a1c;color:#ffbc91}pre{background:#101720}.pill{background:#233248}}" +
    '</style></head><body><main><header><h1>Faithfulness shadow replay</h1><p class="muted">Dataset ' +
    escape(run.dataset.version) + " · sampled " + escape(run.dataset.sampledAt) + " · " +
    articles.length + " recent D1 articles · " + claimCount +
    ' claims</p><p><strong>Scope:</strong> Clef ran against recent production summaries and source text. The stored Llama decisions are a comparison baseline, not human gold labels. This replay did not write to D1, trigger remediation, archive articles, or publish content. Review every disagreement before considering a production change.</p></header><section class="cards">' +
    stats + "</section>" + alignment + "<section><h2>Article and claim details</h2>" + articleHtml +
    "</section></main></body></html>";
}
