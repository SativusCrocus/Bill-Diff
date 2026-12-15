import { density, needsRescue, badMath } from "./rules";
import { parseGenericTabularInvoice } from "../compiler_cache";
import { readDistributor } from "./distributor";
import type { RawInvoiceDocument as Doc } from "../types";
import type { Worker as Recognizer } from "tesseract.js";
import type { PDFPageProxy } from "pdfjs-dist";
let engine: Promise<Recognizer> | undefined;
async function recognize(canvas: HTMLCanvasElement) {
  if (!engine)
    engine = import("tesseract.js").then((t) =>
      t.createWorker("eng", 1, {
        workerPath: "/ocr/worker.min.js",
        workerBlobURL: false,
        corePath: "/ocr/tesseract-core-lstm.wasm.js",
        langPath: "/ocr",
      }),
    );
  try {
    return (await (await engine).recognize(canvas)).data;
  } catch (err) {
    engine = undefined;
    throw err;
  }
}
async function raster(page: PDFPageProxy) {
  const canvas = document.createElement("canvas");
  const unit = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({
    scale: Math.min(2.4, 2200 / Math.max(unit.width, unit.height)),
  });
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  await page.render({ canvasContext: canvas.getContext("2d")!, viewport })
    .promise;
  return canvas;
}
export type Parsed = { doc: Doc; handwritten: boolean };
export async function readPDF(
  file: File,
  status: (s: string) => void,
  consent: (n: number) => Promise<string>,
  fingerprint: string,
): Promise<Parsed> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = (
    await import("pdfjs-dist/build/pdf.worker.min.mjs?url")
  ).default;
  const start = performance.now();
  const job = pdfjs.getDocument({
    data: await file.arrayBuffer(),
    isEvalSupported: false,
  });
  try {
    const pdf = await job.promise;
    if (pdf.numPages > 30) throw Error("Use at most 30 pages per invoice.");
    let chars = 0,
      confidence = 100;
    const text: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const rows = new Map<number, string[]>();
      for (const item of (await page.getTextContent()).items) {
        if (!("str" in item)) continue;
        chars += item.str.trim().length;
        const y = Math.round(item.transform[5] / 3);
        if (!rows.has(y)) rows.set(y, []);
        rows.get(y)!.push(item.str.trim());
      }
      text.push(
        [...rows.entries()]
          .sort(([a], [b]) => b - a)
          .map(([, r]) => r.filter(Boolean).join(" "))
          .join("\n"),
      );
    }
    const sparse = density(chars, pdf.numPages) < 120;
    performance.measure("bill-diff:text-gate", {
      start,
      end: performance.now(),
    });
    if (sparse) {
      for (let i = 1; i <= pdf.numPages; i++) {
        status("Reading scan locally · page " + i + " of " + pdf.numPages);
        const result = await recognize(await raster(await pdf.getPage(i)));
        text[i - 1] = result.text;
        confidence = Math.min(confidence, result.confidence);
      }
    }
    const full = text.join("\n");
    const ids = new Set(
      [
        ...full.matchAll(
          /invoice\s*(?:#|no\.?|number)\s*[:\-]?\s*([A-Z0-9-]+)/gi,
        ),
      ].map((m) => m[1]),
    );
    if (ids.size > 1)
      throw Error("Split different invoice numbers into separate files.");
    const doc =
      readDistributor(full, file.name) ??
      parseGenericTabularInvoice(full, file.name);
    const pages = text.flatMap((s, i) =>
      (
        readDistributor(s, file.name) ??
        parseGenericTabularInvoice(s, file.name)
      ).lines.map(() => i + 1),
    );
    doc.lines.forEach((l, i) => (l.page_number = pages[i] ?? 1));
    if (sparse && needsRescue(confidence, ...badMath(doc))) {
      if (pdf.numPages > 4)
        throw Error(
          "Rescue covers four pages. Try structured data or a clearer PDF.",
        );
      const challenge = await consent(pdf.numPages);
      const images = [];
      for (let i = 1; i <= pdf.numPages; i++)
        images.push(
          (await raster(await pdf.getPage(i))).toDataURL("image/jpeg", 0.82),
        );
      const response = await fetch("/api/ocr-rescue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ images, fingerprint, consent: true, challenge }),
        signal: AbortSignal.timeout(60000),
      });
      if (!response.ok)
        throw Error("Rescue unavailable. Check the page allowance or try CSV.");
      return (await response.json()) as Parsed;
    }
    if (!doc.lines.length)
      throw Error("No invoice rows recognised. Try CSV or JSON.");
    return {
      doc,
      handwritten:
        sparse || /handwritten|dock edit|receiver correction/i.test(full),
    };
  } finally {
    await job.destroy();
  }
}
