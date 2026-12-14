import type { RawInvoiceDocument } from "../types";
// Selected line facts only. See docs/sample-sources.md. Each total is the
// subtotal of these lines, never the amount due on the original document.
function extract(
  invoice: string,
  date: string,
  items: [string, number, number, number][],
): RawInvoiceDocument {
  return {
    invoice_id: invoice,
    invoice_number: invoice,
    vendor_name: "Sysco",
    vertical: "staples",
    invoice_date: date,
    document_type: "INVOICE",
    total_stated: items.reduce((sum, item) => sum + item[3], 0) / 100,
    lines: items.map(([description, quantity, unit, ext], i) => ({
      description,
      quantity,
      uom: "CS",
      line_number: i + 1,
      line_type: "PRODUCT",
      billed_unit_price: unit / 100,
      billed_extended: ext / 100,
    })),
  };
}
export const publicPair = [
  extract("REDACTED-A", "2024-07-26", [
    ["Ice cream bars", 1, 6225, 6225],
    ["Ice cream sandwiches", 1, 4495, 4495],
    ["Breaded chicken tenders", 4, 5669, 22676],
  ]),
  extract("REDACTED-B", "2024-08-02", [
    ["Spiced chicken tenders", 2, 5429, 10858],
    ["Crinkle cut fries", 1, 4989, 4989],
    ["Marinara cups", 1, 2838, 2838],
  ]),
];
