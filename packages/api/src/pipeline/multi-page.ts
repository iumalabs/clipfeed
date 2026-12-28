import { extractArticle, type ExtractedArticle, MAX_TEXT_CHARS } from "./extract.ts";
import { safeFetchText } from "./ssrf.ts";

// Bounds the extra requests and parsing one article can cause. Reviews often
// have 6 to 10 short pages with the conclusions on the last one.
export const MAX_ARTICLE_PAGES = 10;

function withoutTrailingSlash(path: string): string {
  return path.replace(/\/+$/, "");
}

// Returns the URL of page `pageNumber` when `href` points to it, else null.
// `rel="next"` is also used for "next post" links, and the href comes from an
// untrusted page, so only "<article path>/<page number>" on the article's own
// origin is accepted.
export function resolveNextPageUrl(
  href: string | null,
  articleUrl: string,
  pageNumber: number,
): string | null {
  if (!href) return null;
  try {
    const article = new URL(articleUrl);
    const next = new URL(href, article);
    if (next.origin !== article.origin) return null;
    const expected = `${withoutTrailingSlash(article.pathname)}/${pageNumber}`;
    return withoutTrailingSlash(next.pathname) === expected ? next.toString() : null;
  } catch {
    return null;
  }
}

export interface MultiPageText {
  textContent: string;
  pages: number;
}

// Appends the text of the article's following pages to its first page. A page
// that cannot be loaded ends the walk and keeps the text collected so far: a
// partial article is still worth summarizing.
export async function appendFollowingPages(
  first: ExtractedArticle,
  articleUrl: string,
  fetchText: (url: string) => Promise<string> = safeFetchText,
): Promise<MultiPageText> {
  const texts = [first.textContent];
  let length = first.textContent.length;
  let href = first.nextPageHref;

  while (texts.length < MAX_ARTICLE_PAGES && length < MAX_TEXT_CHARS) {
    const url = resolveNextPageUrl(href, articleUrl, texts.length + 1);
    if (!url) break;
    try {
      const page = extractArticle(await fetchText(url));
      if (!page.textContent || texts.includes(page.textContent)) break;
      texts.push(page.textContent);
      length += page.textContent.length;
      href = page.nextPageHref;
    } catch (err) {
      console.warn(JSON.stringify({
        event: "article_page_failed",
        url,
        error: err instanceof Error ? err.message : String(err),
      }));
      break;
    }
  }

  return { textContent: texts.join("\n\n").slice(0, MAX_TEXT_CHARS), pages: texts.length };
}
