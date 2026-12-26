import "../env.d.ts";
import { type ExtractedArticle, MAX_TEXT_CHARS } from "./extract.ts";

// GitHub shows a PDF inside a viewer page that has no text of its own.
export function pdfFileUrl(articleUrl: string): string {
  const url = new URL(articleUrl);
  const path = url.pathname.match(/^\/([^/]+\/[^/]+)\/blob\/(.+\.pdf)$/i);
  if (url.hostname !== "github.com" || !path) return articleUrl;
  return `https://raw.githubusercontent.com/${path[1]}/${path[2]}`;
}

// The converter starts with a file name and the PDF's metadata, and adds a title
// per page. None of it is document text, and on a scan without a text layer it
// is all there is, so it must not count towards the minimum text length.
function removeConverterHeadings(markdown: string): string {
  return markdown
    .replace(/^# document\.pdf\s+(?:## Metadata\n[\s\S]*?)?^## Contents[ \t]*$/m, "")
    .replace(/^### Page \d+[ \t]*$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Reads the text of a PDF with Workers AI Markdown Conversion, which is free of
// charge for PDFs.
export async function extractPdf(
  converter: MarkdownConverter,
  bytes: Uint8Array,
  fallbackTitle?: string,
): Promise<ExtractedArticle> {
  const result = await converter.toMarkdown({
    name: "document.pdf",
    blob: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/pdf" }),
  });
  if (result.format === "error") throw new Error(`pdf conversion failed: ${result.error}`);
  return {
    title: fallbackTitle ?? null,
    byline: null,
    textContent: removeConverterHeadings(result.data).slice(0, MAX_TEXT_CHARS),
    publishedAt: null,
    nextPageHref: null,
  };
}
