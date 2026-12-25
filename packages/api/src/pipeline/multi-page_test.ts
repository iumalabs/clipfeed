import { assertEquals, assertStringIncludes } from "@std/assert";
import { extractArticle, MAX_TEXT_CHARS } from "./extract.ts";
import { appendFollowingPages, MAX_ARTICLE_PAGES, resolveNextPageUrl } from "./multi-page.ts";

const ARTICLE_URL = "https://example.com/some-review/";

function pageHtml(text: string, nextHref?: string): string {
  const next = nextHref ? `<link rel="next" href="${nextHref}" />` : "";
  const filler = "This sentence makes the paragraph long enough to count as article text. ";
  return `<html><head><title>Review</title>${next}</head><body><article>
    <p>${text} ${filler.repeat(5)}</p><p>${filler.repeat(5)}</p></article></body></html>`;
}

function fetcher(pages: Record<string, string>) {
  const requested: string[] = [];
  const fetchText = (url: string) => {
    requested.push(url);
    return url in pages ? Promise.resolve(pages[url]) : Promise.reject(new Error("404"));
  };
  return { requested, fetchText };
}

Deno.test("resolveNextPageUrl: accepts only the expected page of the same article", () => {
  const next = (href: string | null, page = 2, url = ARTICLE_URL) =>
    resolveNextPageUrl(href, url, page);

  assertEquals(next(`${ARTICLE_URL}2/`), `${ARTICLE_URL}2/`);
  assertEquals(next("/some-review/2"), "https://example.com/some-review/2");
  assertEquals(
    next("/some-review/2/", 2, "https://example.com/some-review?utm_source=rss"),
    `${ARTICLE_URL}2/`,
  );
  assertEquals(next(null), null);
  assertEquals(next(`${ARTICLE_URL}3/`), null);
  assertEquals(next("https://example.com/another-post/"), null);
  assertEquals(next("https://evil.example/some-review/2/"), null);
  assertEquals(next("http://example.com/some-review/2/"), null);
  assertEquals(next("http://["), null);
});

Deno.test("appendFollowingPages: joins the pages in order", async () => {
  const { requested, fetchText } = fetcher({
    [`${ARTICLE_URL}2/`]: pageHtml("Second page results.", `${ARTICLE_URL}3/`),
    [`${ARTICLE_URL}3/`]: pageHtml("Third page conclusion."),
  });
  const first = extractArticle(pageHtml("First page intro.", `${ARTICLE_URL}2/`));

  const { textContent, pages } = await appendFollowingPages(first, ARTICLE_URL, fetchText);

  assertEquals(pages, 3);
  assertEquals(requested, [`${ARTICLE_URL}2/`, `${ARTICLE_URL}3/`]);
  const positions = ["First page intro.", "Second page results.", "Third page conclusion."]
    .map((s) => textContent.indexOf(s));
  assertEquals(positions.includes(-1), false);
  assertEquals(positions, positions.toSorted((a, b) => a - b));
});

Deno.test("appendFollowingPages: does not request a next post", async () => {
  const { requested, fetchText } = fetcher({});
  const first = extractArticle(pageHtml("Only page.", "https://example.com/next-post/"));

  const result = await appendFollowingPages(first, ARTICLE_URL, fetchText);

  assertEquals(requested, []);
  assertEquals(result, { textContent: first.textContent, pages: 1 });
});

Deno.test("appendFollowingPages: keeps the collected text when a later page fails", async () => {
  const { fetchText } = fetcher({
    [`${ARTICLE_URL}2/`]: pageHtml("Second page results.", `${ARTICLE_URL}3/`),
  });
  const first = extractArticle(pageHtml("First page intro.", `${ARTICLE_URL}2/`));

  const { textContent, pages } = await appendFollowingPages(first, ARTICLE_URL, fetchText);

  assertEquals(pages, 2);
  assertStringIncludes(textContent, "Second page results.");
});

Deno.test("appendFollowingPages: stops when a page repeats earlier text", async () => {
  const html = pageHtml("Same page.", `${ARTICLE_URL}2/`);
  const { requested, fetchText } = fetcher({ [`${ARTICLE_URL}2/`]: html });

  const { pages } = await appendFollowingPages(extractArticle(html), ARTICLE_URL, fetchText);

  assertEquals(pages, 1);
  assertEquals(requested.length, 1);
});

Deno.test("appendFollowingPages: limits the number of pages and the text length", async () => {
  const pages: Record<string, string> = {};
  for (let n = 2; n <= 20; n++) {
    pages[`${ARTICLE_URL}${n}/`] = pageHtml(`Page number ${n}.`, `${ARTICLE_URL}${n + 1}/`);
  }
  const first = extractArticle(pageHtml("First page intro.", `${ARTICLE_URL}2/`));
  const many = fetcher(pages);
  assertEquals(
    (await appendFollowingPages(first, ARTICLE_URL, many.fetchText)).pages,
    MAX_ARTICLE_PAGES,
  );
  assertEquals(many.requested.length, MAX_ARTICLE_PAGES - 1);

  const nearLimit = { ...first, textContent: "x".repeat(MAX_TEXT_CHARS - 10) };
  const long = fetcher(pages);
  const result = await appendFollowingPages(nearLimit, ARTICLE_URL, long.fetchText);
  assertEquals(result.textContent.length, MAX_TEXT_CHARS);
  assertEquals(long.requested.length, 1);
});
