import { assertEquals, assertRejects } from "@std/assert";
import { extractPdf, pdfFileUrl } from "./pdf.ts";

function converter(result: Record<string, unknown>): MarkdownConverter {
  return { toMarkdown: () => Promise.resolve(result) } as unknown as MarkdownConverter;
}

const BYTES = new TextEncoder().encode("%PDF-1.7");

Deno.test("pdfFileUrl: turns a GitHub viewer page into the file itself", () => {
  assertEquals(
    pdfFileUrl("https://github.com/owner/repo/blob/main/papers/paper.pdf"),
    "https://raw.githubusercontent.com/owner/repo/main/papers/paper.pdf",
  );
});

Deno.test("pdfFileUrl: leaves every other URL as it is", () => {
  for (
    const url of [
      "https://github.com/owner/repo/blob/main/README.md",
      "https://example.com/owner/repo/blob/main/paper.pdf",
      "https://example.com/paper.pdf",
    ]
  ) assertEquals(pdfFileUrl(url), url);
});

Deno.test("extractPdf: keeps the document text without the converter's headings", async () => {
  const data =
    "# document.pdf\n## Metadata\n- Title=draft.docx\n\n\n\n## Contents\n### Page 1\n# Real heading\n\nFirst.\n\n\n\n" +
    "### Page 2\nSecond.\n";
  const result = await extractPdf(converter({ format: "markdown", data }), BYTES, "Title [pdf]");
  assertEquals(result.textContent, "# Real heading\n\nFirst.\n\nSecond.");
  assertEquals(result.title, "Title [pdf]");
});

Deno.test("extractPdf: a scan without a text layer has no text", async () => {
  const pages = Array.from({ length: 40 }, (_, i) => `### Page ${i + 1}\n\n\n\n`).join("\n");
  const data = `# document.pdf\n## Contents\n${pages}`;
  const result = await extractPdf(converter({ format: "markdown", data }), BYTES);
  assertEquals(result.textContent, "");
});

Deno.test("extractPdf: a conversion error is reported", async () => {
  await assertRejects(
    () => extractPdf(converter({ format: "error", error: "encrypted" }), BYTES),
    Error,
    "pdf conversion failed: encrypted",
  );
});
