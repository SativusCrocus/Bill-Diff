import Papa from "papaparse";
import { CacheEd2Registry } from "../src/index.ts";

function csv(text, filename) {
  const parsed = Papa.parse(text, {
    header: true,
    skipEmptyLines: "greedy",
    transformHeader: (h) => h.trim().toLowerCase(),
    transform: (v) => v.trim(),
  });
  if (parsed.errors.length) throw Error("Check CSV quoting and column counts.");
  const invoices = new Map();
  for (const row of parsed.data) {
    const {
      invoice_number,
      vendor_name,
      invoice_date,
      vertical = "staples",
    } = row;
    const key = JSON.stringify([vendor_name, invoice_number]);
    if (!invoices.has(key))
      invoices.set(key, {
        invoice_number,
        vendor_name,
        invoice_date,
        vertical,
        invoice_id: key,
        source_filename: filename,
        document_type: "INVOICE",
        total_stated: 0,
        lines: [],
      });
    const doc = invoices.get(key);
    if (doc.invoice_date !== invoice_date || doc.vertical !== vertical)
      throw Error("Conflicting dates or sectors on the same invoice.");
    if (!row.quantity || !row.billed_unit_price || !row.billed_extended)
      throw Error("CSV needs quantity, billed_unit_price and billed_extended.");
    const line = {
      line_number: doc.lines.length + 1,
      page_number: 1,
      line_type: row.line_type?.toUpperCase() || "PRODUCT",
      description: row.description,
      vendor_sku: row.vendor_sku,
      uom: row.uom || "EA",
      pack_size: row.pack_size,
      quantity: Number(row.quantity),
      billed_unit_price: Number(row.billed_unit_price),
      billed_extended: Number(row.billed_extended),
      actual_weight: row.actual_weight ? Number(row.actual_weight) : undefined,
    };
    if (![line.quantity, line.billed_unit_price, line.billed_extended].every(Number.isFinite))
      throw Error("Check CSV quantities and amounts.");
    doc.lines.push(line);
    doc.total_stated = Number(
      (doc.total_stated + line.billed_extended).toFixed(2),
    );
  }
  return [...invoices.values()];
}

export async function readFiles(files) {
  if (!files.length) throw Error("Select at least one file.");
  if (files.filter((f) => /\.pdf$/i.test(f.name)).length > 3)
    throw Error("Choose up to three PDFs per audit.");
  const docs = [],
    registry = new CacheEd2Registry();
  for (const file of files) {
    let batch;
    if (/\.csv$/i.test(file.name)) batch = csv(await file.text(), file.name);
    else if (/\.json$/i.test(file.name))
      batch = [].concat(JSON.parse(await file.text()));
    else if (/\.pdf$/i.test(file.name)) {
      const { extractPdfTextInBrowser } = await import("./pdf_worker");
      const { fullText } = await extractPdfTextInBrowser(file);
      batch = [
        (await registry.parseWithFallback(fullText, file.name)).document,
      ];
    } else throw Error("Use PDF, CSV or JSON files.");
    if (!batch.length) throw Error("No invoices found.");
    for (const doc of batch) {
      if (!Array.isArray(doc?.lines) || !doc.lines.length)
        throw Error("No readable rows. Use a text PDF or structured data.");
      if (doc.currency && doc.currency !== "USD")
        throw Error("Only USD invoices are supported.");
      if (
        ![doc.vendor_name, doc.invoice_number, doc.invoice_id].every(
          (v) => typeof v === "string" && v.trim(),
        ) ||
        !/^\d{4}-\d\d-\d\d$/.test(doc.invoice_date) ||
        !Number.isFinite(Date.parse(doc.invoice_date)) ||
        !["staples", "freight", "saas", "utilities", "labor"].includes(
          doc.vertical,
        ) ||
        !["INVOICE", "CREDIT_MEMO", "QUOTE_RATE_SHEET"].includes(
          doc.document_type,
        ) ||
        !Number.isFinite(doc.total_stated)
      )
        throw Error(
          "Check vendor, invoice ID, number, date, sector, document type and total.",
        );
      for (const l of doc.lines) {
        if (
          !l.description?.trim() ||
          ![
            "PRODUCT",
            "FEE",
            "FUEL_SURCHARGE",
            "TAX",
            "DEDUCTION_OR_CREDIT",
          ].includes(l.line_type) ||
          ![
            l.line_number,
            l.quantity,
            l.billed_unit_price,
            l.billed_extended,
            l.actual_weight ?? 0,
          ].every(Number.isFinite)
        )
          throw Error("Check line descriptions, types, numbers and amounts.");
      }
      docs.push(doc);
    }
  }
  return docs;
}
