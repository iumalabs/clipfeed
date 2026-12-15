import {
  type EvalCase,
  type MetricDefinition,
  type SuiteCaseResult,
  type SuiteRun,
  type VariantSpec,
} from "./types.ts";
import { escapeHtml as escape } from "./util.ts";

export interface MetricAggregate {
  key: string;
  label: string;
  aggregation: MetricDefinition["aggregation"];
  format: MetricDefinition["format"];
  value: number | null;
  reportedCases: number;
}

export interface VariantSummary {
  variantId: string;
  name: string;
  modelId: string;
  provider: string;
  prompt: VariantSpec["prompt"];
  parameters: Record<string, unknown>;
  cases: number;
  valid: number;
  firstPassValid: number;
  invalid: number;
  errors: number;
  attempts: number;
  medianLatencyMs: number | null;
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    missingInputAttempts: number;
    missingOutputAttempts: number;
  };
  cost: {
    estimatedUsd: number | null;
    measuredUsd: number | null;
    missingEstimatedAttempts: number;
    missingMeasuredAttempts: number;
    estimatedCostPerValidUsd: number | null;
    measuredCostPerValidUsd: number | null;
  };
  metrics: Record<string, MetricAggregate>;
}

function metricDefinitionsFor(
  run: SuiteRun,
  results: Array<SuiteCaseResult>,
): MetricDefinition[] {
  const definitions = [...(run.metrics ?? [])];
  const known = new Set(definitions.map((definition) => definition.key));
  for (const result of results) {
    if (!result.metrics) continue;
    for (const key of Object.keys(result.metrics)) {
      if (known.has(key)) continue;
      known.add(key);
      definitions.push({ key, label: key, aggregation: "mean" });
    }
  }
  return definitions;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return (sorted[middle] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2;
}

export function summarizeVariant(run: SuiteRun, variant: VariantSpec): VariantSummary {
  const results = run.cases.filter((row) => row.variantId === variant.id);
  const attempts = results.flatMap((row) => row.attempts);
  const valid = results.filter((row) => row.status === "valid").length;
  const firstPassValid = results.filter((row) => row.attempts[0]?.output != null).length;
  const invalid = results.filter((row) => row.status === "invalid").length;
  const errors = results.filter((row) => row.status === "error").length;
  const durations = results.map((row) =>
    row.attempts.reduce((sum, attempt) => sum + attempt.latencyMs, 0)
  );
  const missingInputAttempts = attempts.filter((attempt) => attempt.usage.inputTokens === null)
    .length;
  const missingOutputAttempts = attempts.filter((attempt) => attempt.usage.outputTokens === null)
    .length;
  const inputTokens = missingInputAttempts === 0
    ? attempts.reduce((sum, attempt) => sum + (attempt.usage.inputTokens ?? 0), 0)
    : null;
  const outputTokens = missingOutputAttempts === 0
    ? attempts.reduce((sum, attempt) => sum + (attempt.usage.outputTokens ?? 0), 0)
    : null;
  const missingEstimatedAttempts = attempts.filter((attempt) => attempt.cost.estimatedUsd === null)
    .length;
  const missingMeasuredAttempts = attempts.filter((attempt) => attempt.cost.measuredUsd === null)
    .length;
  const estimatedUsd = missingEstimatedAttempts === 0
    ? attempts.reduce((sum, attempt) => sum + (attempt.cost.estimatedUsd ?? 0), 0)
    : null;
  const measuredUsd = missingMeasuredAttempts === 0
    ? attempts.reduce((sum, attempt) => sum + (attempt.cost.measuredUsd ?? 0), 0)
    : null;
  const definitions = metricDefinitionsFor(run, results);
  const metrics: Record<string, MetricAggregate> = {};
  for (const definition of definitions) {
    const values = results.flatMap((row) => {
      const value = row.metrics?.[definition.key];
      return typeof value === "number" && Number.isFinite(value) ? [value] : [];
    });
    const value = values.length === 0
      ? null
      : definition.aggregation === "sum"
      ? values.reduce((sum, item) => sum + item, 0)
      : values.reduce((sum, item) => sum + item, 0) / values.length;
    metrics[definition.key] = {
      key: definition.key,
      label: definition.label,
      aggregation: definition.aggregation,
      format: definition.format,
      value,
      reportedCases: values.length,
    };
  }
  return {
    variantId: variant.id,
    name: variant.name,
    modelId: variant.model.id,
    provider: variant.model.provider,
    prompt: variant.prompt,
    parameters: variant.parameters,
    cases: results.length,
    valid,
    firstPassValid,
    invalid,
    errors,
    attempts: attempts.length,
    medianLatencyMs: median(durations),
    usage: { inputTokens, outputTokens, missingInputAttempts, missingOutputAttempts },
    cost: {
      estimatedUsd,
      measuredUsd,
      missingEstimatedAttempts,
      missingMeasuredAttempts,
      estimatedCostPerValidUsd: estimatedUsd !== null && valid > 0 ? estimatedUsd / valid : null,
      measuredCostPerValidUsd: measuredUsd !== null && valid > 0 ? measuredUsd / valid : null,
    },
    metrics,
  };
}

export function summarizeRun(run: SuiteRun): VariantSummary[] {
  return run.variants.map((variant) => summarizeVariant(run, variant));
}

function formatMetric(value: number | null, format: MetricDefinition["format"]): string {
  if (value === null) return "—";
  if (format === "percent") return `${(value * 100).toFixed(1)}%`;
  if (format === "usd") return `$${value.toFixed(4)}`;
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function formatNumber(value: number | null, digits = 1): string {
  return value === null ? "—" : value.toFixed(digits);
}

function formatUsd(value: number | null): string {
  return value === null ? "—" : `$${value.toFixed(5)}`;
}

function deltaCell(
  candidate: number | null,
  baseline: number | null,
  format: (value: number) => string,
): string {
  if (candidate === null || baseline === null) return "—";
  const delta = candidate - baseline;
  const prefix = delta > 0 ? "+" : "";
  return `${prefix}${format(delta)}`;
}

function summaryRows(
  summaries: VariantSummary[],
  baselineId: string | null,
): string {
  const baseline = summaries.find((summary) => summary.variantId === baselineId) ?? null;
  const metricKeys = [...new Set(summaries.flatMap((summary) => Object.keys(summary.metrics)))];
  return summaries.map((summary) => {
    const isBaseline = summary.variantId === baselineId;
    const metricCells = metricKeys.map((key) => {
      const metric = summary.metrics[key];
      const baseMetric = baseline?.metrics[key] ?? null;
      const delta = !isBaseline && baseline && metric && baseMetric
        ? deltaCell(
          metric.value,
          baseMetric.value,
          (value) => formatMetric(value, metric.format),
        )
        : "—";
      return `<td>${escape(formatMetric(metric?.value ?? null, metric?.format))}${
        delta !== "—" ? `<small> (${escape(delta)})</small>` : ""
      }</td>`;
    }).join("");
    return `<tr><th scope="row">${escape(summary.name)}<small>${
      escape(summary.variantId)
    }</small></th>` +
      `<td>${summary.cases}</td><td>${summary.firstPassValid}</td><td>${summary.valid}</td>` +
      `<td>${summary.attempts}</td><td>${summary.invalid}</td><td>${summary.errors}</td>` +
      `<td>${
        formatNumber(summary.medianLatencyMs === null ? null : summary.medianLatencyMs / 1000, 2)
      } s</td>` +
      `<td>${summary.usage.inputTokens === null ? "—" : summary.usage.inputTokens}${
        summary.usage.missingInputAttempts
          ? `<small> missing in ${summary.usage.missingInputAttempts}</small>`
          : ""
      }</td>` +
      `<td>${summary.usage.outputTokens === null ? "—" : summary.usage.outputTokens}${
        summary.usage.missingOutputAttempts
          ? `<small> missing in ${summary.usage.missingOutputAttempts}</small>`
          : ""
      }</td>` +
      `<td>${formatUsd(summary.cost.estimatedUsd)}<small>est.</small></td>` +
      `<td>${formatUsd(summary.cost.measuredUsd)}<small>measured</small></td>` +
      `<td>${formatUsd(summary.cost.estimatedCostPerValidUsd)}<small>est. / valid</small></td>` +
      `<td>${formatUsd(summary.cost.measuredCostPerValidUsd)}<small>measured / valid</small></td>` +
      metricCells +
      `</tr>`;
  }).join("");
}

const STYLE = `
:root{color-scheme:light dark;--border:color-mix(in srgb,CanvasText 20%,Canvas);--muted:color-mix(in srgb,CanvasText 68%,Canvas)}
body{margin:0;background:Canvas;color:CanvasText;font:1rem/1.55 system-ui,sans-serif}
main{max-width:88rem;margin:auto;padding:clamp(1rem,4vw,3.5rem)}
h1,h2,h3,h4{line-height:1.2}.muted,small{color:var(--muted)}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums;text-align:left}
th,td{padding:.65rem;border-bottom:1px solid var(--border);white-space:nowrap;vertical-align:top}
article{border-top:1px solid var(--border);padding:1.4rem 0}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,24rem),1fr));gap:1rem;margin-top:1rem}
.card{min-width:0;padding:1rem;border:1px solid var(--border);border-radius:.65rem}
.card h3{margin:0}.status{font-weight:600}
details{margin:.6rem 0}summary{cursor:pointer;font-weight:600}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;max-height:28rem;overflow:auto;padding:.8rem;background:color-mix(in srgb,CanvasText 6%,Canvas)}
`;

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${
    escape(title)
  }</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}

function pretty(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? "null";
  } catch {
    return String(value);
  }
}

function variantCards(run: SuiteRun, baselineId: string | null, filterVariant?: string): string {
  const cases = run.dataset.cases as EvalCase[];
  return cases.map((entry, index) => {
    const rows = run.cases.filter((row) =>
      row.caseId === entry.id && (!filterVariant || row.variantId === filterVariant)
    ).map((row) => {
      const variant = run.variants.find((item) => item.id === row.variantId);
      const attempts = row.attempts.map((attempt) =>
        `<details><summary>Attempt ${attempt.number} · ${attempt.latencyMs} ms · ${
          escape(attempt.error ?? (attempt.violations.join("; ") || "ok"))
        }</summary><p>${escape(attempt.returnedModel ?? "model not reported")} · ${
          attempt.usage.inputTokens === null
            ? "input tokens n/a"
            : `${attempt.usage.inputTokens} input tokens`
        } · ${
          attempt.usage.outputTokens === null
            ? "output tokens n/a"
            : `${attempt.usage.outputTokens} output tokens`
        } · est. ${formatUsd(attempt.cost.estimatedUsd)} · measured ${
          formatUsd(attempt.cost.measuredUsd)
        }</p>${
          attempt.rawOutput !== null ? `<pre>${escape(attempt.rawOutput)}</pre>` : ""
        }</details>`
      ).join("");
      const isBaseline = row.variantId === baselineId;
      return `<section class="card" data-case data-variant="${
        escape(row.variantId)
      }" data-status="${row.status}">` +
        `<h3>${escape(variant?.name ?? row.variantId)}${
          isBaseline ? " <small>baseline</small>" : ""
        }</h3><p class="status">${escape(row.status)}${
          row.error ? ` · ${escape(row.error)}` : ""
        }</p>${
          row.output !== null
            ? `<h4>Parsed output</h4><pre>${escape(pretty(row.output))}</pre>`
            : ""
        }${
          row.metrics ? `<h4>Metrics</h4><pre>${escape(pretty(row.metrics))}</pre>` : ""
        }${attempts}</section>`;
    }).join("");
    return `<article id="case-${index + 1}"><h2>${escape(entry.id)}</h2>` +
      `<p class="muted">Case ${escape(entry.id)}</p>` +
      `<details><summary>Input</summary><pre>${escape(pretty(entry.input))}</pre></details>` +
      `<details><summary>Reference and criteria</summary><pre>${
        escape(pretty({ reference: entry.reference, criteria: entry.criteria }))
      }</pre></details><div class="cards">${rows}</div></article>`;
  }).join("");
}

function runDetails(run: SuiteRun): string {
  const variants = run.variants.map((variant) =>
    `<li><strong>${escape(variant.name)}</strong> · ${escape(variant.id)} · model ${
      escape(variant.model.id)
    } · provider ${escape(variant.model.provider)}${
      variant.model.protocol ? ` · protocol ${escape(variant.model.protocol)}` : ""
    } · prompt ${escape(variant.prompt.id)}@${escape(variant.prompt.version)} (${
      escape(variant.prompt.sha256)
    }) · params ${escape(pretty(variant.parameters))}</li>`
  ).join("");
  const metadata = run.metadata
    ? `<dt>Metadata</dt><dd><pre>${escape(pretty(run.metadata))}</pre></dd>`
    : "";
  return `<section id="run"><h2>Run details</h2><dl>` +
    `<dt>Suite</dt><dd>${escape(run.suite.id)}@${escape(run.suite.version)}</dd>` +
    `<dt>Run ID</dt><dd>${escape(run.runId)}</dd>` +
    `<dt>Created</dt><dd>${escape(run.createdAt)}</dd>` +
    `<dt>Dataset</dt><dd>${escape(run.dataset.version)} · sha256 ${
      escape(run.dataset.sha256)
    } · ${run.dataset.cases.length} cases</dd>` +
    `${metadata}</dl><h3>Variants</h3><ul>${variants}</ul></section>`;
}

export function renderSuiteReport(
  run: SuiteRun,
  options: { baselineVariantId?: string | null } = {},
): string {
  if (run.format !== "iuma-eval-run/1") throw new Error("Unsupported evaluation run format.");
  const baselineId = options.baselineVariantId === undefined
    ? run.baselineVariantId
    : options.baselineVariantId;
  const summaries = summarizeRun(run);
  const metricHeaders = [...new Set(summaries.flatMap((summary) => Object.keys(summary.metrics)))]
    .map((key) => {
      const metric = summaries.flatMap((summary) => summary.metrics[key]).find(Boolean);
      return `<th>${escape(metric?.label ?? key)}</th>`;
    }).join("");
  const header =
    `<tr><th>Variant</th><th>Cases</th><th>First pass</th><th>Valid</th><th>Attempts</th>` +
    `<th>Invalid</th><th>Errors</th><th>Median latency</th><th>Input tokens</th><th>Output tokens</th>` +
    `<th>Estimated cost</th><th>Measured cost</th><th>Est. / valid</th><th>Measured / valid</th>${metricHeaders}</tr>`;
  const body =
    `<header><h1>Evaluation run report</h1><p class="muted">${escape(run.suite.id)} · dataset ${
      escape(run.dataset.version)
    } · ${escape(run.createdAt)}</p></header>` +
    `<section id="summary"><h2>Variant summary</h2><div class="scroll"><table><thead>${header}</thead>` +
    `<tbody>${summaryRows(summaries, baselineId)}</tbody></table></div>` +
    `<p class="muted">A dash means the provider did not report that metric; it is kept distinct from a reported zero. Cost is computed across all attempts.</p></section>` +
    `<section id="cases"><h2>Cases</h2>${variantCards(run, baselineId)}</section>${
      runDetails(run)
    }`;
  return page("Evaluation run report", body);
}

export interface SuiteComparison {
  baseline: { run: SuiteRun; summary: VariantSummary };
  candidate: { run: SuiteRun; summary: VariantSummary };
  cases: Array<{
    caseId: string;
    baseline: SuiteCaseResult | null;
    candidate: SuiteCaseResult | null;
  }>;
}

export function compareSuiteRuns(
  baselineRun: SuiteRun,
  candidateRun: SuiteRun,
  options: { baselineVariantId?: string; candidateVariantId?: string } = {},
): SuiteComparison {
  if (baselineRun.format !== "iuma-eval-run/1" || candidateRun.format !== "iuma-eval-run/1") {
    throw new Error("Unsupported evaluation run format.");
  }
  if (baselineRun.suite.id !== candidateRun.suite.id) {
    throw new Error("Cannot compare runs from different suites.");
  }
  if (
    baselineRun.dataset.sha256 !== candidateRun.dataset.sha256 ||
    baselineRun.dataset.version !== candidateRun.dataset.version
  ) {
    throw new Error("Baseline and candidate must use identical dataset snapshots.");
  }
  const baselineIds = new Set(baselineRun.dataset.cases.map((entry) => entry.id));
  const candidateIds = new Set(candidateRun.dataset.cases.map((entry) => entry.id));
  if (
    baselineIds.size !== candidateIds.size ||
    [...baselineIds].some((id) => !candidateIds.has(id)) ||
    baselineRun.cases.length !== candidateRun.cases.length
  ) {
    throw new Error("Baseline and candidate must cover identical cases.");
  }
  const baselineVariantId = options.baselineVariantId ?? baselineRun.baselineVariantId ??
    baselineRun.variants[0]?.id;
  const candidateVariantId = options.candidateVariantId ?? candidateRun.baselineVariantId ??
    candidateRun.variants[0]?.id;
  const baselineVariant = baselineRun.variants.find((variant) => variant.id === baselineVariantId);
  const candidateVariant = candidateRun.variants.find((variant) =>
    variant.id === candidateVariantId
  );
  if (!baselineVariant || !candidateVariant) {
    throw new Error("Selected comparison variant is missing from its run.");
  }
  const baselineById = new Map(
    baselineRun.cases.filter((row) => row.variantId === baselineVariant.id).map((row) => [
      row.caseId,
      row,
    ]),
  );
  const candidateById = new Map(
    candidateRun.cases.filter((row) => row.variantId === candidateVariant.id).map((row) => [
      row.caseId,
      row,
    ]),
  );
  if (
    baselineById.size !== baselineRun.dataset.cases.length ||
    candidateById.size !== candidateRun.dataset.cases.length
  ) {
    throw new Error("Baseline and candidate must contain one result per case.");
  }
  const cases = baselineRun.dataset.cases.map((entry) => ({
    caseId: entry.id,
    baseline: baselineById.get(entry.id) ?? null,
    candidate: candidateById.get(entry.id) ?? null,
  }));
  return {
    baseline: { run: baselineRun, summary: summarizeVariant(baselineRun, baselineVariant) },
    candidate: { run: candidateRun, summary: summarizeVariant(candidateRun, candidateVariant) },
    cases,
  };
}

function compareRow(
  label: string,
  baseline: number | null,
  candidate: number | null,
  render: (value: number) => string,
): string {
  return `<tr><th scope="row">${escape(label)}</th><td>${
    baseline === null ? "—" : escape(render(baseline))
  }</td><td>${candidate === null ? "—" : escape(render(candidate))}</td><td>${
    escape(deltaCell(candidate, baseline, render))
  }</td></tr>`;
}

export function renderComparisonReport(comparison: SuiteComparison): string {
  const { baseline, candidate } = comparison;
  const metricKeys = [
    ...new Set([
      ...Object.keys(baseline.summary.metrics),
      ...Object.keys(candidate.summary.metrics),
    ]),
  ];
  const metricRows = metricKeys.map((key) => {
    const base = baseline.summary.metrics[key];
    const cand = candidate.summary.metrics[key];
    return compareRow(
      base?.label ?? cand?.label ?? key,
      base?.value ?? null,
      cand?.value ?? null,
      (value) => formatMetric(value, base?.format ?? cand?.format),
    );
  }).join("");
  const rows = [
    compareRow("Cases", baseline.summary.cases, candidate.summary.cases, (v) => String(v)),
    compareRow(
      "First-pass valid",
      baseline.summary.firstPassValid,
      candidate.summary.firstPassValid,
      (v) => String(v),
    ),
    compareRow("Valid", baseline.summary.valid, candidate.summary.valid, (v) => String(v)),
    compareRow("Invalid", baseline.summary.invalid, candidate.summary.invalid, (v) => String(v)),
    compareRow("Errors", baseline.summary.errors, candidate.summary.errors, (v) => String(v)),
    compareRow("Attempts", baseline.summary.attempts, candidate.summary.attempts, (v) => String(v)),
    compareRow(
      "Median case latency",
      baseline.summary.medianLatencyMs,
      candidate.summary.medianLatencyMs,
      (v) => `${(v / 1000).toFixed(2)} s`,
    ),
    compareRow(
      "Input tokens",
      baseline.summary.usage.inputTokens,
      candidate.summary.usage.inputTokens,
      (v) => String(v),
    ),
    compareRow(
      "Output tokens",
      baseline.summary.usage.outputTokens,
      candidate.summary.usage.outputTokens,
      (v) => String(v),
    ),
    compareRow(
      "Estimated cost",
      baseline.summary.cost.estimatedUsd,
      candidate.summary.cost.estimatedUsd,
      (v) => `$${v.toFixed(5)}`,
    ),
    compareRow(
      "Measured cost",
      baseline.summary.cost.measuredUsd,
      candidate.summary.cost.measuredUsd,
      (v) => `$${v.toFixed(5)}`,
    ),
    compareRow(
      "Estimated cost / valid",
      baseline.summary.cost.estimatedCostPerValidUsd,
      candidate.summary.cost.estimatedCostPerValidUsd,
      (v) => `$${v.toFixed(5)}`,
    ),
    compareRow(
      "Measured cost / valid",
      baseline.summary.cost.measuredCostPerValidUsd,
      candidate.summary.cost.measuredCostPerValidUsd,
      (v) => `$${v.toFixed(5)}`,
    ),
    ...(metricRows ? [metricRows] : []),
  ].join("");
  const caseById = new Map(baseline.run.dataset.cases.map((entry) => [entry.id, entry]));
  const caseCards = comparison.cases.map((item, index) => {
    const entry = caseById.get(item.caseId);
    const card = (label: string, result: SuiteCaseResult | null) => {
      if (!result) return `<section class="card"><h3>${escape(label)}</h3><p>Missing</p></section>`;
      const attempts = result.attempts.map((attempt) =>
        `<li>Attempt ${attempt.number}: ${attempt.latencyMs} ms · ${
          escape(attempt.error ?? (attempt.violations.join("; ") || "ok"))
        } · est. ${formatUsd(attempt.cost.estimatedUsd)} · measured ${
          formatUsd(attempt.cost.measuredUsd)
        }</li>`
      ).join("");
      return `<section class="card" data-case data-status="${result.status}"><h3>${
        escape(label)
      }</h3>` +
        `<p class="status">${escape(result.status)} · ${result.attempts.length} attempt(s)</p>` +
        `<ul>${attempts}</ul>${
          result.output !== null ? `<pre>${escape(pretty(result.output))}</pre>` : ""
        }${result.metrics ? `<pre>${escape(pretty(result.metrics))}</pre>` : ""}</section>`;
    };
    return `<article id="case-${index + 1}"><h2>${escape(item.caseId)}</h2>` +
      (entry
        ? `<details><summary>Input, reference and criteria</summary><pre>${
          escape(pretty({
            input: entry.input,
            reference: entry.reference,
            criteria: entry.criteria,
          }))
        }</pre></details>`
        : "") +
      `<div class="cards">${card(baseline.summary.name, item.baseline)}${
        card(candidate.summary.name, item.candidate)
      }</div></article>`;
  }).join("");
  const body =
    `<header><h1>Evaluation baseline comparison</h1><p class="muted">${
      escape(baseline.run.suite.id)
    } · dataset ${escape(baseline.run.dataset.version)} · sha256 ${
      escape(baseline.run.dataset.sha256)
    }</p></header>` +
    `<section id="summary"><h2>Baseline vs. candidate</h2><div class="scroll"><table>` +
    `<thead><tr><th>Metric</th><th>Baseline: ${escape(baseline.summary.name)} (${
      escape(baseline.summary.variantId)
    })</th><th>Candidate: ${escape(candidate.summary.name)} (${
      escape(candidate.summary.variantId)
    })</th><th>Δ candidate − baseline</th></tr></thead><tbody>${rows}</tbody></table></div>` +
    `<p class="muted">Missing provider usage or cost stays a dash rather than zero; check the saved runs for missing-attempt counts.</p></section>` +
    `<section id="cases"><h2>Case comparison</h2>${caseCards}</section>` +
    runDetails(baseline.run) + runDetails(candidate.run);
  return page("Evaluation baseline comparison", body);
}
