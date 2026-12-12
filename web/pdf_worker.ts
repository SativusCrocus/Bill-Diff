import * as pdfjsLib from "pdfjs-dist";

// Bind pdf.js Web Worker via Vite asset URL so PDF parsing runs off the main thread
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url
).toString();

export interface ExtractedPdfResult {
  filename: string;
  pageCount: number;
  fullText: string;
  pages: Array<{ pageNumber: number; text: string }>;
}

/**
 * Extracts line-ordered text from a vendor invoice PDF completely in-browser using pdfjs-dist Web Worker.
 */
export async function extractPdfTextInBrowser(
  file: File
): Promise<ExtractedPdfResult> {
  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) });
  const pdf = await loadingTask.promise;

  const pages: Array<{ pageNumber: number; text: string }> = [];

  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const textContent = await page.getTextContent();
    const linesByY = new Map<number, string[]>();

    for (const item of textContent.items) {
      if (!("str" in item)) continue;
      const str = item.str.trim();
      if (!str) continue;
      const y = Math.round(item.transform[5] / 3) * 3;
      const bucket = linesByY.get(y) ?? [];
      bucket.push(str);
      linesByY.set(y, bucket);
    }

    const orderedLines = Array.from(linesByY.entries())
      .sort((a, b) => b[0] - a[0])
      .map(([, tokens]) => tokens.join(" "));

    pages.push({
      pageNumber: p,
      text: orderedLines.join("\n")
    });
  }

  return {
    filename: file.name,
    pageCount: pdf.numPages,
    fullText: pages.map((pg) => pg.text).join("\n"),
    pages
  };
}
