import { assert, assertEquals } from "@std/assert";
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
