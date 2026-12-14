import type { RawInvoiceDocument as Doc } from "../types";
// One common selectable Sysco layout. Reject partial rows instead of
// interpreting pack count as order quantity or SKU as a unit price.
export function readDistributor(text: string, name: string): Doc | undefined {
  if (!/sysco/i.test(text) || !/(item code|extended price)/i.test(text)) return;
  const fields = text.match(
    /(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\s+\d+\s+(\d{5,})/,
  );
  if (!fields) return;
  const [, month, day, year, num] = fields;
  const lines: Doc["lines"] = [];
  for (const row of text.split("\n")) {
    const m = row
      .trim()
      .match(
        /^(?:[A-Z]\s+)?(\d+(?:\.\d+)?)\s+(CS|EA|LB)\s+(?:(\d+)\s+)?(\d+(?:\.\d+)?)\s*(LB|OZ|CT|GM|GAL|EA)\s+(.+?)\s+(\d{5,})\s+\$?([\d,]+\.\d{2,4})\s+\$?([\d,]+\.\d{2})(?:\s+[A-Z*])?$/i,
      );
    if (!m) continue;
    const [, qty, uom, count, size, unit, description, sku, price, amount] = m;
    lines.push({
      description,
      line_number: lines.length + 1,
      line_type: "PRODUCT",
      quantity: +qty,
      uom,
      pack_size: (count ?? 1) + "/" + size + " " + unit,
      vendor_sku: sku,
      billed_unit_price: +price.replaceAll(",", ""),
      billed_extended: +amount.replaceAll(",", ""),
    });
  }
  if (!lines.length) return;
  const stated = text.match(
    /(?:total due|invoice total)\s*:?\s*\$?([\d,]+\.\d{2})/i,
  );
  return {
    invoice_id: "sysco-" + num,
    invoice_number: num,
    vendor_name: "Sysco",
    vertical: "staples",
    document_type: "INVOICE",
    invoice_date: [
      year.length === 2 ? "20" + year : year,
      month.padStart(2, "0"),
      day.padStart(2, "0"),
    ].join("-"),
    source_filename: name,
    lines,
    total_stated: stated
      ? Number(stated[1].replaceAll(",", ""))
      : lines.reduce((s, l) => s + l.billed_extended, 0),
  };
}
