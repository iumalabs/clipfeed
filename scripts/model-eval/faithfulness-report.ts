interface Claim {
  text: string;
  verdict: Verdict;
  evidence: string;
}

type Verdict = "supported" | "unsupported" | "contradicted";

interface Article {
  id: string;
  title: string;
  source: string | null;
  originalLanguage: string;
  text: string;
  textSha256: string;
  claims: Claim[];
}

interface Dataset {
  version: string;
  sampledAt: string;
  articles: Article[];
}

interface Attempt {
  http: number;
  elapsed: number;
  data: Record<string, unknown> | null;
}

interface Case {
  articleId: string;
  model: string;
  modelId: string;
  attempts: Attempt[];
}

interface Pilot {
  dataset: Dataset;
  cases: Case[];
}

interface Judgement {
  verdict: Verdict | null;
  confidence: number | null;
  evidence: string | null;
}

const verdicts = new Set<Verdict>(["supported", "unsupported", "contradicted"]);

function escape(value: unknown): string {
  return String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const cleaned = value.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}

function answerFor(row: Case, index: number): Judgement {
  const data = row.attempts.at(-1)?.data;
  if (!data) return { verdict: null, confidence: null, evidence: null };

  if (row.modelId.startsWith("@cf/cloudflare/")) {
    const answers = data.answers;
    if (!answers || typeof answers !== "object") {
      return { verdict: null, confidence: null, evidence: null };
    }
    const answer = (answers as Record<string, unknown>)[`c${index + 1}`];
    if (!answer || typeof answer !== "object") {
      return { verdict: null, confidence: null, evidence: null };
    }
    const value = answer as Record<string, unknown>;
    const probs = value.probabilities && typeof value.probabilities === "object"
      ? (value.probabilities as Record<string, unknown>)[String(value.choice)]
      : null;
    return {
      verdict: verdicts.has(value.choice as Verdict) ? value.choice as Verdict : null,
      confidence: typeof value.confidence === "number"
        ? value.confidence
        : typeof probs === "number"
        ? probs
        : null,
      evidence: null,
    };
  }

  const response = parseJson(data.response);
  const claims = response && typeof response === "object"
    ? (response as Record<string, unknown>).claims
    : null;
  const claim = Array.isArray(claims)
    ? claims.find((entry) =>
      entry && typeof entry === "object" && (entry as Record<string, unknown>).i === index + 1
    )
    : null;
  if (!claim || typeof claim !== "object") {
    return { verdict: null, confidence: null, evidence: null };
  }
  const value = claim as Record<string, unknown>;
  return {
    verdict: verdicts.has(value.verdict as Verdict) ? value.verdict as Verdict : null,
    confidence: null,
    evidence: typeof value.evidence === "string" ? value.evidence : null,
  };
}

function checkedPilot(value: unknown): Pilot {
  if (!value || typeof value !== "object") throw new Error("Invalid faithfulness pilot JSON.");
  const pilot = value as Record<string, unknown>;
  if (!pilot.dataset || typeof pilot.dataset !== "object" || !Array.isArray(pilot.cases)) {
    throw new Error("Pilot JSON must include a dataset and cases.");
  }
  const dataset = pilot.dataset as Record<string, unknown>;
  if (!Array.isArray(dataset.articles) || dataset.articles.length === 0) {
    throw new Error("Pilot dataset must contain articles.");
  }
  const ids = new Set<string>();
  for (const raw of dataset.articles) {
    if (!raw || typeof raw !== "object") throw new Error("Invalid article in pilot dataset.");
    const article = raw as Record<string, unknown>;
    if (
      typeof article.id !== "string" || ids.has(article.id) || typeof article.text !== "string" ||
      !Array.isArray(article.claims) || article.claims.length === 0
    ) throw new Error("Invalid or duplicate pilot article.");
    ids.add(article.id);
    for (const claim of article.claims) {
      if (
        !claim || typeof claim !== "object" || typeof (claim as Claim).text !== "string" ||
        !verdicts.has((claim as Claim).verdict)
      ) throw new Error("Invalid labeled claim in pilot dataset.");
    }
  }
  for (const row of pilot.cases) {
    if (
      !row || typeof row !== "object" || !ids.has((row as Case).articleId) ||
      typeof (row as Case).model !== "string" || typeof (row as Case).modelId !== "string" ||
      !Array.isArray((row as Case).attempts)
    ) throw new Error("Invalid model case in pilot JSON.");
  }
  return value as Pilot;
}

export function renderFaithfulnessReport(value: unknown): string {
  const pilot = checkedPilot(value);
  const articles = pilot.dataset.articles;
  const cases = pilot.cases;
  const models = [...new Map(cases.map((row) => [row.modelId, row.model])).entries()];
  const results = new Map<string, Judgement[]>();
  const articleById = new Map(articles.map((article) => [article.id, article]));

  for (const row of cases) {
    const article = articleById.get(row.articleId)!;
    results.set(
      `${row.articleId}\0${row.modelId}`,
      article.claims.map((_, index) => answerFor(row, index)),
    );
  }

  const summary = models.map(([modelId, model]) => {
    const judgements = articles.flatMap((article) =>
      results.get(`${article.id}\0${modelId}`) ?? article.claims.map(() => ({
        verdict: null,
        confidence: null,
        evidence: null,
      }))
    );
    const labels = articles.flatMap((article) => article.claims.map((claim) => claim.verdict));
    const matched = judgements.filter((answer, index) => answer.verdict === labels[index]).length;
    const classes = [...verdicts].map((verdict) => {
      const indices = labels.flatMap((label, index) => label === verdict ? [index] : []);
      const correct = indices.filter((index) => judgements[index].verdict === verdict).length;
      return `${verdict} ${correct}/${indices.length}`;
    });
    const latency = cases.filter((row) => row.modelId === modelId).flatMap((row) =>
      row.attempts.map((attempt) => attempt.elapsed)
    );
    const mean = latency.length
      ? latency.reduce((sum, item) => sum + item, 0) / latency.length
      : null;
    const completed = cases.filter((row) => row.modelId === modelId).flatMap((row) => row.attempts)
      .filter((attempt) => attempt.http === 200).length;
    return `<tr><th scope="row">${escape(model)}</th><td>${matched}/${labels.length}</td><td>${
      classes.map(escape).join(" · ")
    }</td><td>${
      mean === null ? "—" : `${mean.toFixed(2)} s`
    }</td><td>${completed}/${articles.length} responses</td></tr>`;
  }).join("");

  const rows = articles.map((article, articleIndex) => {
    const claims = article.claims.map((claim, claimIndex) => {
      const predictions = models.map(([modelId, model]) => {
        const answer = results.get(`${article.id}\0${modelId}`)?.[claimIndex] ?? {
          verdict: null,
          confidence: null,
          evidence: null,
        };
        const correct = answer.verdict === claim.verdict;
        const confidence = answer.confidence === null
          ? ""
          : ` · confidence ${(answer.confidence * 100).toFixed(0)}%`;
        const evidence = answer.evidence
          ? `<blockquote>Model evidence: ${escape(answer.evidence)}</blockquote>`
          : "";
        return `<li class="${correct ? "match" : "mismatch"}"><strong>${escape(model)}</strong>: ${
          escape(answer.verdict ?? "no response")
        }${confidence}${evidence}</li>`;
      }).join("");
      const mark = models.every(([modelId]) =>
          results.get(`${article.id}\0${modelId}`)?.[claimIndex]?.verdict === claim.verdict
        )
        ? "Matches label"
        : "Disagrees with label";
      return `<section class="claim"><p class="truth"><strong>Gold label · ${
        escape(claim.verdict)
      }</strong> · ${escape(mark)}</p><blockquote>${escape(claim.text)}</blockquote>${
        claim.evidence
          ? `<p><strong>Gold source evidence</strong></p><blockquote>${
            escape(claim.evidence)
          }</blockquote>`
          : `<p class="muted">No gold source evidence was labeled.</p>`
      }<ul>${predictions}</ul></section>`;
    }).join("");
    const duration = cases.filter((row) => row.articleId === article.id).flatMap((row) =>
      row.attempts
    )
      .reduce((sum, attempt) => sum + attempt.elapsed, 0);
    return `<article id="article-${articleIndex + 1}"><h2>${
      escape(article.title)
    }</h2><p class="muted">${escape(article.source ?? "Source not specified")} · ${
      escape(article.originalLanguage)
    } · ${escape(article.id)} · ${
      duration.toFixed(2)
    } s total</p>${claims}<details><summary>Source article text</summary><pre>${
      escape(article.text)
    }</pre></details></article>`;
  }).join("");

  const claimCount = articles.reduce((sum, article) => sum + article.claims.length, 0);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>ClipFeed · Faithfulness eval</title><style>
:root{color-scheme:light dark;--line:color-mix(in srgb,CanvasText 20%,Canvas);--muted:color-mix(in srgb,CanvasText 65%,Canvas)}body{margin:0;background:Canvas;color:CanvasText;font:1rem/1.55 system-ui,sans-serif}main{max-width:76rem;margin:auto;padding:clamp(1rem,4vw,3rem)}h1{font-size:clamp(2rem,5vw,3.3rem);line-height:1.1}h2{line-height:1.2}article{border-top:1px solid var(--line);padding:1.5rem 0}.muted{color:var(--muted)}.scroll{overflow:auto}table{width:100%;border-collapse:collapse;text-align:left}th,td{padding:.65rem;border-bottom:1px solid var(--line);vertical-align:top}.claim{border:1px solid var(--line);border-radius:.65rem;margin:1rem 0;padding:1rem}.claim blockquote{margin:.45rem 0;padding:.5rem .8rem;border-left:3px solid var(--line);white-space:pre-wrap}.truth{margin:.1rem 0}.match .truth{color:#198754}.mismatch{color:#b54708}li{margin:.45rem 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:32rem;overflow:auto;padding:1rem;background:color-mix(in srgb,CanvasText 6%,Canvas)}summary{cursor:pointer;font-weight:600}
</style></head><body><main><header><h1>Fact-checking: Clef and the current judge</h1><p class="muted">Dataset ${
    escape(pilot.dataset.version)
  } · ${
    escape(pilot.dataset.sampledAt)
  } · ${articles.length} articles · ${claimCount} labeled claims · preliminary pilot results</p></header><section><h2>Model summary</h2><div class="scroll"><table><thead><tr><th>Model</th><th>Correct</th><th>By class</th><th>Mean latency</th><th>Successful responses</th></tr></thead><tbody>${summary}</tbody></table></div><p class="muted">This small pilot is not a basis for a production switch. A response is counted as correct when its verdict exactly matches the human label.</p></section><section><h2>Claims, evidence, and disagreements</h2>${rows}</section></main></body></html>`;
}
