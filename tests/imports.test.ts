import { describe, expect, it } from "vitest";
import { runDiffEngine } from "../src/index";
// @ts-expect-error Browser glue is JavaScript and is exercised via Vite.
import { readFiles } from "../web/imports.js";

const header =
  "vendor_name,invoice_number,invoice_date,vertical,description,quantity,uom,billed_unit_price,billed_extended";
const row =
  '"Paper, Mill",P-101,2026-10-01,staples,Receipt rolls,10,EA,4.00,40.00';
const csv = (...rows: string[]) => ({
  name: "lines.csv",
  text: async () => [header, ...rows].join("\n"),
});
describe("Workspace imports", () => {
  it("preserves quoted commas and separates vendors using the same invoice number", async () => {
    const docs = await readFiles([csv(row, row.replace("Paper", "Other"))]);
    expect(docs).toHaveLength(2);
    expect(docs[0].vendor_name).toBe("Paper, Mill");
  });
  it("reproduces a five dollar increase", async () => {
    const docs = await readFiles([
      csv(
        row,
        row
          .replace("101", "102")
          .replace("10-01", "11-01")
          .replace("4.00,40.00", "4.50,45.00"),
      ),
    ]);
    expect(runDiffEngine(docs).net_recoverable_cents).toBe(500n);
  });
  it("rejects a bad batch without returning partial results", async () => {
    await expect(
      readFiles([csv(row), csv(row.replace("40.00", "oops"))]),
    ).rejects.toThrow(/amounts/);
    await expect(
      readFiles(Array(4).fill({ name: "test.pdf" })),
    ).rejects.toThrow(/three PDFs/);
  });
});
