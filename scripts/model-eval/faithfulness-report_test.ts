import { assert, assertStringIncludes } from "@std/assert";
import { renderFaithfulnessReport } from "./faithfulness-report.ts";

Deno.test("faithfulness report compares labels, shows evidence, and escapes private text", () => {
  const html = renderFaithfulnessReport({
    dataset: {
      version: "fixture-1",
      sampledAt: "2026-12-11T00:00:00Z",
      articles: [{
        id: "article-1",
        title: "<script>title</script>",
        source: "fixture",
        originalLanguage: "en",
        text: "<img src=x onerror=alert(1)>",
        textSha256: "abc123",
        claims: [
          {
            text: "Claim one",
            verdict: "supported",
            evidence: "Source says <b>yes</b>",
          },
          {
            text: "Claim two",
            verdict: "contradicted",
            evidence: "Source says no",
          },
          {
            text: "Claim three",
            verdict: "unsupported",
            evidence: "",
          },
        ],
      }],
    },
    cases: [
      {
        articleId: "article-1",
        model: "Clef",
        modelId: "@cf/cloudflare/clef",
        attempts: [{
          http: 200,
          elapsed: 0.5,
          data: {
            answers: {
              c1: { choice: "supported", confidence: 0.9 },
              c2: { choice: "unsupported", confidence: 0.6 },
              c3: { choice: "unsupported", confidence: 0.8 },
            },
          },
        }],
      },
      {
        articleId: "article-1",
        model: "Llama 3.3",
        modelId: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        attempts: [{
          http: 200,
          elapsed: 1.2,
          data: {
            response: JSON.stringify({
              claims: [
                { i: 1, verdict: "supported", evidence: "Source says yes" },
                { i: 2, verdict: "contradicted", evidence: "Source says no" },
                { i: 3, verdict: "unsupported", evidence: "" },
              ],
            }),
          },
        }],
      },
    ],
  });

  assertStringIncludes(html, "Llama 3.3</th><td>3/3");
  assertStringIncludes(html, "Clef</th><td>2/3");
  assertStringIncludes(html, "Disagrees with label");
  assertStringIncludes(html, "Gold source evidence");
  assertStringIncludes(html, "Source says &lt;b&gt;yes&lt;/b&gt;");
  assertStringIncludes(html, "&lt;img src=x onerror=alert(1)&gt;");
  assert(!html.includes("<script>title</script>"));
  assert(!html.includes("<img src=x onerror=alert(1)>"));
  assertStringIncludes(html, "default-src 'none'");
});

Deno.test("faithfulness report rejects malformed labeled claims", () => {
  let rejected = false;
  try {
    renderFaithfulnessReport({
      dataset: {
        version: "fixture-1",
        sampledAt: "2026-12-11T00:00:00Z",
        articles: [{
          id: "article-1",
          title: "Fixture",
          source: null,
          originalLanguage: "en",
          text: "source",
          textSha256: "hash",
          claims: [{ text: "Claim", verdict: "maybe", evidence: "" }],
        }],
      },
      cases: [],
    });
  } catch {
    rejected = true;
  }
  assert(rejected);
});
