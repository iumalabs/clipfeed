import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { extractArticle } from "./extract.ts";

Deno.test("extractArticle: strips comments, style, and svg blocks from extracted text", () => {
  const html = `<html><body><article><h1>Title</h1><!-- a comment -->
    <style>.foo { color: red; }</style>
    <svg><text>svg text should not appear</text></svg>
    <p>Real paragraph content here for the article body, long enough to matter.</p>
  </article></body></html>`;

  const result = extractArticle(html);

  assertEquals(result.textContent.includes("svg text should not appear"), false);
  assertEquals(result.textContent.includes("color: red"), false);
  assertEquals(result.textContent.includes("a comment"), false);
  assert(result.textContent.includes("Real paragraph content"));
});

Deno.test("extractArticle: strips a huge <script> block BEFORE capping, so it can't push real content past HTML_PARSE_CAP", () => {
  // Without strip-before-cap ordering, this 3MB script (which alone exceeds
  // the 1.5MB cap) would push the article content entirely past the parse
  // boundary, leaving nothing to extract.
  const junkScript = `<script>${"x".repeat(3_000_000)}</script>`;
  const html = `<html><head><title>Real Title</title></head><body>${junkScript}<article><p>${
    "Real article content. ".repeat(50)
  }</p></article></body></html>`;

  const result = extractArticle(html);

  assertEquals(result.title, "Real Title");
  assert(result.textContent.includes("Real article content"));
});

Deno.test("extractArticle: caps parser input at HTML_PARSE_CAP bytes even for legitimately large non-script content", () => {
  // 2MB of plain filler (no noise tags to strip) — still over the 1.5MB cap,
  // so a <title> placed after it must be truncated away and never reach the
  // parser at all.
  const filler = "y".repeat(2_000_000);
  const html =
    `<html><body><article><p>${filler}</p></article><title>Should Not Survive</title></body></html>`;

  const result = extractArticle(html, "Fallback Title");

  assertEquals(result.title, "Fallback Title");
});

// --- Task 62: published-date extraction wired into extractArticle ---

Deno.test("extractArticle: publishedAt is read from JSON-LD, which survives noise-stripping", () => {
  const html = `<html><head>
    <script type="application/ld+json">{"@type":"Article","datePublished":"2026-07-10T08:00:00.000Z"}</script>
  </head><body><article><p>${"Real article content. ".repeat(20)}</p></article></body></html>`;

  const result = extractArticle(html);

  assertEquals(result.publishedAt, "2026-07-10T08:00:00.000Z");
});

Deno.test("extractArticle: a non-JSON-LD <script> block is still stripped as noise", () => {
  const html = `<html><head>
    <script>window.trackingJunk = ${"x".repeat(1000)};</script>
  </head><body><article><p>${"Real article content. ".repeat(20)}</p></article></body></html>`;

  const result = extractArticle(html);

  assertEquals(result.textContent.includes("trackingJunk"), false);
});

Deno.test("extractArticle: publishedAt is null when no date metadata is present", () => {
  const html = `<html><body><article><p>${
    "Real article content. ".repeat(20)
  }</p></article></body></html>`;

  const result = extractArticle(html);

  assertEquals(result.publishedAt, null);
});

// --- Security-fix follow-up: the hand-rolled pre-cap <script> scanner ---

Deno.test("extractArticle: a huge non-JSON-LD script alongside a JSON-LD block still yields both the date and the content", () => {
  const junkScript = `<script>${"x".repeat(3_000_000)}</script>`;
  const jsonLd =
    `<script type="application/ld+json">{"@type":"Article","datePublished":"2026-07-10T08:00:00.000Z"}</script>`;
  const html = `<html><head>${jsonLd}</head><body>${junkScript}<article><p>${
    "Real article content. ".repeat(50)
  }</p></article></body></html>`;

  const result = extractArticle(html);

  assertEquals(result.publishedAt, "2026-07-10T08:00:00.000Z");
  assert(result.textContent.includes("Real article content"));
});

Deno.test("extractArticle: a tag whose name merely starts with 'script' is not treated as a <script>", () => {
  const html = `<html><body><scripter>not a script tag, should survive</scripter><article><p>${
    "Real article content. ".repeat(20)
  }</p></article></body></html>`;

  const result = extractArticle(html);

  assert(result.textContent.includes("Real article content"));
});

Deno.test("extractArticle: an unterminated <script> tag does not crash extraction", () => {
  const html = `<html><body><article><p>${
    "Real article content. ".repeat(20)
  }</p></article><script>var neverClosed = 1;`;

  const result = extractArticle(html);

  assert(result.textContent.includes("Real article content"));
});

Deno.test("extractArticle: a '<!--' inside a <style> does not swallow the article (thehackernews.com)", () => {
  const html = `<html><head><title>T</title>
    <style>
<!-- /*<style id='page-skin-1' type='text/css'>
*/
</style>
    <style>.a { color: red; }</style></head><body>
    <!-- ad slot -->
    <article><p>${"Real article content. ".repeat(50)}</p></article>
    <style>.b { color: blue; }</style></body></html>`;

  const { textContent } = extractArticle(html);

  assert(textContent.includes("Real article content."));
  assertEquals(textContent.includes("color:"), false);
});

Deno.test("extractArticle: a <style> inside a comment does not swallow the article", () => {
  const html = `<html><body><!-- <style> --><article><p>${
    "Real article content. ".repeat(50)
  }</p></article><style>.b { color: blue; }</style></body></html>`;

  assert(extractArticle(html).textContent.includes("Real article content."));
});

const longParagraph = (topic: string) =>
  `<p>${`${topic} is described here in a full sentence, with commas, and detail. `.repeat(6)}</p>`;

Deno.test("extractArticle: keeps every part of a body split around an ad (arstechnica.com)", () => {
  const part = (body: string) =>
    `<div class="grid"><div class="col"><div class="post-content">${body}</div></div><div class="rail"></div></div>`;
  const html = `<html><body><div class="app"><main>
    <article><header><h1>Split story</h1></header>${part(longParagraph("The opening"))}</article>
    <div class="ad-wrapper"><div class="ad"></div></div>
    <div class="more"><div class="page">
      ${part(longParagraph("The middle") + longParagraph("The ending").repeat(3))}
    </div></div>
    </main></div></body></html>`;

  const { textContent } = extractArticle(html);

  const positions = ["The opening", "The middle", "The ending"].map((s) => textContent.indexOf(s));
  assert(positions.every((p) => p >= 0), `missing part: ${positions}`);
  assertEquals(positions, [...positions].sort((a, b) => a - b));
});

Deno.test("extractArticle: does not join bodies of separate posts that have their own headings", () => {
  const post = (title: string, body: string) =>
    `<section><header><h2>${title}</h2></header><div class="wrap"><div class="post-content">${body}</div></div></section>`;
  const html = `<html><body><main>
    ${post("First", longParagraph("The first post"))}
    ${post("Second", longParagraph("The second post").repeat(4))}
    </main></body></html>`;

  assertEquals(extractArticle(html).textContent.includes("The first post"), false);
});

Deno.test("extractArticle: prefers a short post over a longer sidebar (simonwillison.net)", () => {
  const html = `<html><body><div id="wrapper">
    <div class="banner">Sponsored by: Example, build faster with our checklist, today.</div>
    <div id="primary"><div class="entry"><p>Two new plugins today:</p>
      <ul><li><a href="/a">plugin-a</a> imports data from a URL into a table</li>
      <li><a href="/b">plugin-b</a> searches open data portals</li></ul>
      <p>You can try them out in your browser.</p></div></div>
    <div id="secondary"><div class="metabox"><p>This is a link post, posted today, in a series.</p>
      <section><h3>Monthly briefing</h3>${longParagraph("Sponsorship")}</section></div></div>
    </div></body></html>`;

  const { textContent } = extractArticle(html);

  assertStringIncludes(textContent, "searches open data portals");
  assertEquals(textContent.includes("Sponsorship"), false);
  assertEquals(textContent.includes("Sponsored by"), false);
});

Deno.test("extractArticle: drops the list of other posts from a short post (simonwillison.net)", () => {
  const html = `<html><head><title>Release</title></head><body><div id="wrapper">
    <div id="primary"><div class="entry"><div class="beat-note"><blockquote><ul>
      <li>Added two models to the plugin</li></ul></blockquote></div></div>
      <div class="recent-articles"><h2>Recent articles</h2><ul>
        <li><a href="/a/">An unrelated post about video creation</a> - 13th December 2026</li>
        <li><a href="/b/">An unrelated post about live transcription</a> - 7th December 2026</li>
      </ul></div></div>
    <div id="secondary"><p>Sidebar</p></div>
    </div></body></html>`;

  const { textContent } = extractArticle(html);

  assertStringIncludes(textContent, "Added two models to the plugin");
  assertEquals(textContent.includes("unrelated post"), false);
  assertEquals(textContent.includes("Recent articles"), false);
});

const LONG_PARAGRAPHS = Array.from(
  { length: 4 },
  (_, i) => `<p>Paragraph ${i} of the article, long enough for the extractor to keep it.</p>`,
).join("");

Deno.test("extractArticle: reads a page that omits the optional body tag", () => {
  for (
    const html of [
      `<!DOCTYPE html><html><head><title>Essay</title></head><div>${LONG_PARAGRAPHS}</div></html>`,
      `<HTML><title>Essay</title>${LONG_PARAGRAPHS}`,
      LONG_PARAGRAPHS,
    ]
  ) assert(extractArticle(html).textContent.includes("Paragraph 3 of the article"));
});

Deno.test("extractArticle: reads content that React streams in hidden blocks", () => {
  const html = `<html><body><div>Loading</div>` +
    `<div hidden id="S:0"><article>${LONG_PARAGRAPHS}</article></div></body></html>`;
  assert(extractArticle(html).textContent.includes("Paragraph 3 of the article"));
});

Deno.test("extractArticle: other hidden blocks stay hidden", () => {
  const html = `<html><body><article>${LONG_PARAGRAPHS}</article>` +
    `<div hidden id="menu"><p>Secret menu text that nobody sees.</p></div></body></html>`;
  assertEquals(extractArticle(html).textContent.includes("Secret menu"), false);
});

Deno.test("extractArticle: reads the first post of a Discourse topic without the replies", () => {
  const post = (id: number, text: string) =>
    `<div id="post_${id}" class="topic-body crawler-post"><div class="post">${text}</div></div>`;
  const html = `<html><body><div id="app"></div><noscript><div id="main-outlet">` +
    post(1, LONG_PARAGRAPHS) + post(2, "<p>A reply from someone else.</p>") +
    `</div></noscript></body></html>`;
  const { textContent } = extractArticle(html);
  assert(textContent.includes("Paragraph 3 of the article"));
  assertEquals(textContent.includes("A reply"), false);
});

Deno.test("extractArticle: finds the next page by the link's title when there is no rel=next", () => {
  const html = `<html><body><article>${LONG_PARAGRAPHS}</article>` +
    `<a href="/review/x/3">3</a><a href="/review/x/2" title="Go To Next Page">Next Page</a>` +
    `</body></html>`;
  assertEquals(extractArticle(html).nextPageHref, "/review/x/2");
});

Deno.test("extractArticle: prefers rel=next and ignores unrelated link titles", () => {
  const link = `<a href="/other" title="Next post">Next</a>`;
  const page = (head: string) => `<html><head>${head}</head><body>${link}</body></html>`;
  assertEquals(extractArticle(page("")).nextPageHref, null);
  assertEquals(extractArticle(page(`<link rel="next" href="/a/2">`)).nextPageHref, "/a/2");
});

Deno.test("extractArticle: a short Phoronix page has no pagination or related headlines", () => {
  const html = `<html><body><article class="full"><h1>Review</h1>` +
    `<div class="content"><p>There were some small gains with the new compiler.</p></div>` +
    `<div><a href="/review/x/3" title="Go To Next Page">Next Page</a></div></article>` +
    `<div class="article-box"><header>Related Articles</header>` +
    `<div class="node"><a href="/review/y">Another review of something else entirely</a></div>` +
    `</div></body></html>`;
  const article = extractArticle(html);
  assertStringIncludes(article.textContent, "some small gains");
  assertEquals(article.textContent.includes("Next Page"), false);
  assertEquals(article.textContent.includes("Another review"), false);
  assertEquals(article.nextPageHref, "/review/x/3");
});
