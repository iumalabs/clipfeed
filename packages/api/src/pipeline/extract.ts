import { parseHTML } from "linkedom";
import { Readability } from "@mozilla/readability";
import { extractPublishedDate } from "./publishedDate.ts";

export interface ExtractedArticle {
  title: string | null;
  byline: string | null;
  textContent: string;
  publishedAt: string | null;
  // Raw link to the next page. Untrusted: it may point to
  // another post or another site (see multi-page.ts).
  nextPageHref: string | null;
}

// Long enough for nearly every article. The faithfulness judge reads a longer
// text in parts (see faithfulness.ts), because its context is much smaller.
export const MAX_TEXT_CHARS = 100_000;

// linkedom/Readability cost scales with total DOM node count, not just byte
// size — pages heavy in <script>/<svg>/<template> noise (seen in practice on
// a GitHub repo page: ~330 such tags) can burn disproportionate CPU time
// relative to their actual article content. Stripping that noise on the raw
// string before parseHTML() ever builds a DOM is far cheaper than letting
// Readability score-and-discard it node by node.
//
// Task 62: `<script type="application/ld+json">` blocks are deliberately
// spared — extractPublishedDate (below) reads `datePublished` out of them,
// and they carry no visible text Readability would ever score as article
// content, so keeping them costs nothing.
//
// Comments and tags share one pattern so that whichever starts first wins: a
// "<!--" inside a <style> is CSS text, not a comment, and a "<style>" inside a
// comment is not a tag.
const NOISE_PATTERN = /<!--[\s\S]*?-->|<(style|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi;

function stripCommentsAndNoiseTags(input: string): string {
  let current = input;
  while (true) {
    const next = current.replace(NOISE_PATTERN, "");
    if (next === current) return next;
    current = next;
  }
}

// Bounds the string handed to capBytes/parseHTML so a large non-content
// <script> blob (analytics bundles, inline JSON blobs, etc.) can't crowd real
// article content out past HTML_PARSE_CAP below. This is a size-bound
// optimization only, not a security filter — extractArticle's DOM-based
// removal (after parseHTML, see below) is the authoritative step, and nothing
// here is ever returned as HTML to a client (see CLAUDE.md). Deliberately a
// manual scan for the literal `</script` sequence rather than a single regex
// spanning open-to-close tags: CodeQL's js/bad-tag-filter flags exactly that
// pattern as unreliable, since a lazy/greedy match across an entire document
// can't reliably tell where a script block really ends. Walking the string by
// hand and searching for the literal close tag mirrors how real HTML parsers
// treat <script> as a raw-text element (content inside can't prematurely
// close it), without the backtracking-prone regex.
function stripLargeScriptContentForSizeBound(html: string): string {
  const lower = html.toLowerCase();
  const parts: string[] = [];
  let i = 0;

  while (i < html.length) {
    const openIdx = lower.indexOf("<script", i);
    if (openIdx === -1) {
      parts.push(html.slice(i));
      break;
    }

    const boundaryChar = html[openIdx + 7];
    const isRealTag = boundaryChar === undefined || /[\s>/]/.test(boundaryChar);
    if (!isRealTag) {
      // e.g. "<scripter" — not actually a <script> tag; keep scanning.
      parts.push(html.slice(i, openIdx + 7));
      i = openIdx + 7;
      continue;
    }

    const tagCloseIdx = html.indexOf(">", openIdx);
    if (tagCloseIdx === -1) {
      // Unterminated opening tag — nothing meaningful follows.
      parts.push(html.slice(i));
      break;
    }
    parts.push(html.slice(i, openIdx));
    const openTag = html.slice(openIdx, tagCloseIdx + 1);
    const keepJsonLd = openTag.toLowerCase().includes("application/ld+json");

    const closeIdx = lower.indexOf("</script", tagCloseIdx + 1);
    if (closeIdx === -1) {
      // Unterminated script — the rest of the document is its raw-text
      // content, same as a real parser would treat it.
      if (keepJsonLd) parts.push(html.slice(openIdx));
      break;
    }
    const closeTagEndIdx = html.indexOf(">", closeIdx);
    const end = closeTagEndIdx === -1 ? html.length : closeTagEndIdx + 1;

    if (keepJsonLd) parts.push(html.slice(openIdx, end));
    i = end;
  }

  return parts.join("");
}

function stripNoise(html: string): string {
  return stripCommentsAndNoiseTags(stripLargeScriptContentForSizeBound(html));
}

// 1.5 MB — applied AFTER noise-stripping, so a legitimately large article
// isn't truncated just because it also carried a lot of stripped-out chrome.
const HTML_PARSE_CAP = 1.5 * 1024 * 1024;

function capBytes(input: string, maxBytes: number): string {
  const bytes = new TextEncoder().encode(input);
  if (bytes.length <= maxBytes) return input;
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, maxBytes));
}

const BODY_BLOCK_SELECTOR =
  ".post-content, .entry-content, .article-content, .article-body, [itemprop='articleBody']";

// Some sites split one article body into several blocks around an ad
// (arstechnica.com). Readability needs at least three similar candidates to
// climb to their common ancestor, so with two blocks it keeps only the
// higher-scoring one. Moving the later blocks into the first avoids that. A
// heading between blocks means separate posts, which must stay apart.
function joinSplitBody(document: Document): void {
  const blocks: Element[] = [];
  let headingSinceLastBlock = false;
  for (const el of Array.from(document.querySelectorAll(`h1, h2, h3, ${BODY_BLOCK_SELECTOR}`))) {
    const last = blocks.at(-1);
    if (last?.contains(el)) continue;
    if (!el.matches(BODY_BLOCK_SELECTOR)) {
      headingSinceLastBlock = true;
      continue;
    }
    if (last && (headingSinceLastBlock || el.className !== last.className)) return;
    blocks.push(el);
    headingSinceLastBlock = false;
  }
  const [first, ...rest] = blocks;
  for (const block of rest) {
    first.append(...Array.from(block.childNodes));
    block.remove();
  }
}

// WordPress-style layouts name the content column "primary" and the sidebar
// "secondary". On a short post the sidebar or a banner can outscore the post
// itself (simonwillison.net), so only the content column is kept.
function keepContentColumn(document: Document): void {
  const primary = document.querySelector("#primary");
  if (primary?.querySelector("p") && document.querySelector("#secondary")) {
    document.body.replaceChildren(primary);
  }
}

// Lists of links to other posts can sit inside the content column. On a short
// post Readability keeps them as article text (simonwillison.net, and the
// pagination and "Related Articles" below a phoronix.com page).
const OTHER_POST_LISTS =
  ".recent-articles, article.full > .content ~ *, article.full ~ .article-box";

function removeOtherPostLists(document: Document): void {
  for (const list of Array.from(document.querySelectorAll(OTHER_POST_LISTS))) {
    list.remove();
  }
}

// The <body> tag is optional in HTML, but without it linkedom leaves the content
// outside `document.body`, where Readability does not look.
function ensureBodyTag(html: string): string {
  if (/<body[\s>]/i.test(html)) return html;
  const headEnd = html.match(/<\/head\s*>/i);
  const head = headEnd ? html.slice(0, headEnd.index! + headEnd[0].length) : "";
  const content = html.slice(head.length).replace(/<!doctype[^>]*>|<\/?html\b[^>]*>/gi, "");
  return `${head || "<html>"}<body>${content}</body></html>`;
}

// Some pages send the article in a form that only a script makes visible, and
// Readability skips it:
//  - React streaming sends late content in `<div hidden id="S:0">`.
//  - Discourse forums put the topic for crawlers inside <noscript>. Only the
//    first post is the article; the rest are replies.
function revealScriptedContent(document: Document): void {
  for (const block of Array.from(document.querySelectorAll('div[hidden][id^="S:"]'))) {
    block.removeAttribute("hidden");
  }
  const firstPost = document.querySelector("noscript #main-outlet #post_1 .post");
  if (firstPost) document.body.replaceChildren(firstPost);
}

// Not every site has a `rel="next"` link; phoronix.com only has a "Go To Next
// Page" link in the body. A wrong match is harmless: multi-page.ts accepts only
// the next page of the same article.
function findNextPageHref(document: Document): string | null {
  const link = document.querySelector("link[rel~='next']") ??
    Array.from(document.querySelectorAll("a[href][title]")).find((a) =>
      /^(go to )?next page$/i.test(a.getAttribute("title")!.trim())
    );
  return link?.getAttribute("href") ?? null;
}

// Parses raw HTML server-side and returns plain text only — the caller must
// never forward the original HTML to a client.
export function extractArticle(html: string, fallbackTitle?: string): ExtractedArticle {
  const safeHtml = capBytes(ensureBodyTag(stripNoise(html)), HTML_PARSE_CAP);
  const { document } = parseHTML(safeHtml);

  // Remove executable/non-content scripts structurally, while preserving
  // JSON-LD metadata scripts needed by extractPublishedDate.
  for (const script of Array.from(document.querySelectorAll("script"))) {
    const type = script.getAttribute("type")?.trim().toLowerCase();
    if (type !== "application/ld+json") {
      script.remove();
    }
  }

  // Read before Readability runs — Readability.parse() mutates the DOM it's
  // given (it can strip nodes while scoring/isolating article content), so
  // any read that needs the page's original <head>/<time> markup has to
  // happen first.
  const publishedAt = extractPublishedDate(document);

  const nextPageHref = findNextPageHref(document as unknown as Document);

  revealScriptedContent(document as unknown as Document);
  keepContentColumn(document as unknown as Document);
  removeOtherPostLists(document as unknown as Document);
  joinSplitBody(document as unknown as Document);

  let title: string | null = null;
  let byline: string | null = null;
  let textContent = "";

  try {
    const reader = new Readability(document as unknown as Document);
    const result = reader.parse();
    if (result?.textContent) {
      title = result.title ?? null;
      byline = result.byline ?? null;
      textContent = result.textContent;
    }
  } catch {
    // Readability failed on this markup — fall back to raw body text below.
  }

  if (!textContent) {
    textContent = document.body?.textContent ?? "";
  }
  if (!title) {
    title = fallbackTitle ?? document.querySelector("title")?.textContent ?? null;
  }

  return {
    title,
    byline,
    textContent: textContent.trim().slice(0, MAX_TEXT_CHARS),
    publishedAt,
    nextPageHref,
  };
}
