import { describe, expect, it } from "vitest";
import sampleInvoices from "../fixtures/sample_90d_invoices.json";
import {
  CacheEd2Registry,
  EIA_DIESEL_SERIES_ID,
  emitDisputeEmails,
  formatCents,
  levenshteinDistance,
  parsePackSize,
  runChecksumGate,
  runDiffEngine,
  normalizeInvoices,
  type RawInvoiceDocument
} from "../src/index.js";

describe("bill-diff: 9-line multi-vertical simulation ($5,842.80 exact)", () => {
  const docs = sampleInvoices as RawInvoiceDocument[];
  const report = runDiffEngine(docs);

  it("computes exact $5,842.80 total recoverable overcharges across all 8 flagged anomalies", () => {
    expect(report.net_recoverable_cents).toBe(584280n);
    expect(report.net_recoverable_dollars).toBe(5842.8);
    expect(formatCents(report.net_recoverable_cents)).toBe("$5,842.80");
  });

  it("1. flags Sysco Chicken Breast price creep for exact +$60.00", () => {
    const item = report.anomalies.find(
      (a) => a.invoice_number === "SYS-90412" && a.anomaly_type === "PRICE_CREEP"
    );
    expect(item).toBeDefined();
    expect(item?.overcharge_cents).toBe(6000n);
    expect(item?.base_uom).toBe("lb");
    expect(item?.anchor_effective_unit_price).toBe(2.4);
    expect(item?.billed_effective_unit_price).toBe(2.7);
  });

  it("2. flags US Foods Mozzarella 6/5 LB -> 4/5 LB shrinkflation for exact +$128.00 despite SKU change", () => {
    const item = report.anomalies.find(
      (a) => a.invoice_number === "USF-44392" && a.anomaly_type === "SHRINKFLATION"
    );
    expect(item).toBeDefined();
    expect(item?.overcharge_cents).toBe(12800n);
    expect(item?.base_uom).toBe("lb");
    expect(item?.anchor_effective_unit_price).toBe(3.2);
    expect(item?.billed_effective_unit_price).toBe(4.8);
    expect(item?.baseline_invoice_number).toBe("USF-44010");
  });

  it("3. suppresses Catch-Weight Beef Brisket control ($0.00 overcharge)", () => {
    const falsePositive = report.anomalies.find((a) =>
      a.description.toLowerCase().includes("brisket")
    );
    expect(falsePositive).toBeUndefined();

    const control = report.suppressed_controls.find(
      (c) =>
        c.invoice_number === "SYS-90412" &&
        c.description.toLowerCase().includes("brisket")
    );
    expect(control).toBeDefined();
    expect(control?.is_catch_weight).toBe(true);
    expect(control?.actual_weight).toBe(63.2);
    expect(control?.overcharge_cents).toBe(0n);
    // Naive case-weight calculation ($287.56 / 60 lb = $4.7927/lb) would have falsely exceeded 2% deadband
    expect(control?.naive_case_unit_price).toBeGreaterThan(4.75);
  });

  it("4. flags Regional LTL Fuel Surcharge using EIA diesel index PET.EMD_EPD2D_PTE_NUS_DPG.W for exact +$38.80", () => {
    const item = report.anomalies.find(
      (a) =>
        a.invoice_number === "LTL-77388" &&
        a.anomaly_type === "PRICE_CREEP" &&
        a.description.toLowerCase().includes("fuel")
    );
    expect(item).toBeDefined();
    expect(item?.overcharge_cents).toBe(3880n);
    expect(item?.metadata?.eia_series_id).toBe(EIA_DIESEL_SERIES_ID);
  });

  it("5. flags Regional LTL Liftgate Delivery Fee as NEW_UNAPPROVED_FEE for exact +$135.00", () => {
    const item = report.anomalies.find(
      (a) =>
        a.invoice_number === "LTL-77388" &&
        a.anomaly_type === "NEW_UNAPPROVED_FEE"
    );
    expect(item).toBeDefined();
    expect(item?.overcharge_cents).toBe(13500n);
    expect(item?.metadata?.prior_vendor_invoice_count).toBe(2);
  });

  it("6. flags CloudCRM Enterprise seat creep (365d anchor, 1.0% deadband) for exact +$3,150.00", () => {
    const item = report.anomalies.find(
      (a) => a.invoice_number === "CRM-2026-11" && a.anomaly_type === "PRICE_CREEP"
    );
    expect(item).toBeDefined();
    expect(item?.overcharge_cents).toBe(315000n);
    expect(item?.base_uom).toBe("seat_mo");
    expect(item?.deadband_percent).toBe(1.0);
  });

  it("7. flags Metro Electric Peak Demand charge (365d anchor, 2.0% deadband) for exact +$391.00", () => {
    const item = report.anomalies.find(
      (a) => a.invoice_number === "MEU-2026-11" && a.anomaly_type === "PRICE_CREEP"
    );
    expect(item).toBeDefined();
    expect(item?.overcharge_cents).toBe(39100n);
    expect(item?.base_uom).toBe("kw");
  });

  it("8. flags Apex Mechanical Labor creep (+$360.00) + horizontal math error (+$100.00) = exact +$460.00", () => {
    const hvac412 = report.anomalies.filter(
      (a) => a.invoice_number === "HVAC-412"
    );
    const mathErr = hvac412.find((a) => a.anomaly_type === "ARITHMETIC_ERROR");
    const laborCreep = hvac412.find((a) => a.anomaly_type === "PRICE_CREEP");

    expect(mathErr?.overcharge_cents).toBe(10000n);
    expect(laborCreep?.overcharge_cents).toBe(36000n);

    const combined = hvac412.reduce((s, a) => s + a.overcharge_cents, 0n);
    expect(combined).toBe(46000n);
  });

  it("9. flags Near-Duplicate HVAC-389-A for exact +$1,480.00", () => {
    const dup = report.anomalies.find(
      (a) =>
        a.invoice_number === "HVAC-389-A" &&
        a.anomaly_type === "FUZZY_DUPLICATE"
    );
    expect(dup).toBeDefined();
    expect(dup?.overcharge_cents).toBe(148000n);
    expect(dup?.baseline_invoice_number).toBe("HVAC-389");
    expect(levenshteinDistance("HVAC-389", "HVAC-389-A")).toBe(2);
  });
});

describe("normalizer, checksum gate, credit memos, dispute emitter & CACHE-ED2", () => {
  it("parses compound pack sizes across all supported canonical base units", () => {
    expect(parsePackSize("6/5 LB", "").units_per_case_micro).toBe(30_000_000n);
    expect(parsePackSize("12/16 OZ", "").base_uom).toBe("lb");
    expect(parsePackSize("12/16 OZ", "").units_per_case_micro).toBe(12_000_000n);
    expect(parsePackSize("4/2 QT", "").base_uom).toBe("gal");
    expect(parsePackSize("4/2 QT", "").units_per_case_micro).toBe(2_000_000n);
    expect(parsePackSize("2/15 #", "").base_uom).toBe("lb");
    expect(parsePackSize("2/15 #", "").units_per_case_micro).toBe(30_000_000n);
  });

  it("handles DEDUCTION_OR_CREDIT lines in vertical checksum gate and pairs CREDIT_MEMO documents", () => {
    const docsWithCredit: RawInvoiceDocument[] = [
      {
        invoice_id: "base-1",
        invoice_number: "V-100",
        vendor_name: "Acme Supplies",
        vertical: "staples",
        document_type: "INVOICE",
        invoice_date: "2026-10-01",
        total_stated: 200.0,
        lines: [
          {
            line_number: 1,
            line_type: "PRODUCT",
            vendor_sku: "OIL-GAL",
            description: "Olive Oil 4/1 GAL",
            quantity: 5,
            pack_size: "4/1 GAL",
            billed_unit_price: 40.0,
            billed_extended: 200.0,
            price_basis: "CASE"
          }
        ]
      },
      {
        invoice_id: "curr-2",
        invoice_number: "V-101",
        vendor_name: "Acme Supplies",
        vertical: "staples",
        document_type: "INVOICE",
        invoice_date: "2026-11-01",
        total_stated: 245.0,
        tax_amount: 10.0,
        lines: [
          {
            line_number: 1,
            line_type: "PRODUCT",
            vendor_sku: "OIL-GAL",
            description: "Olive Oil 4/1 GAL",
            quantity: 5,
            pack_size: "4/1 GAL",
            billed_unit_price: 50.0,
            billed_extended: 250.0,
            price_basis: "CASE"
          },
          {
            line_number: 2,
            line_type: "DEDUCTION_OR_CREDIT",
            description: "Volume Rebate",
            quantity: 1,
            billed_unit_price: 15.0,
            billed_extended: 15.0
          }
        ]
      },
      {
        invoice_id: "cm-1",
        invoice_number: "CM-101",
        vendor_name: "Acme Supplies",
        vertical: "staples",
        document_type: "CREDIT_MEMO",
        invoice_date: "2026-11-05",
        referenced_invoice_number: "V-101",
        total_stated: 50.0,
        lines: []
      }
    ];

    const normalized = normalizeInvoices(docsWithCredit);
    const gate = runChecksumGate(normalized[1]);
    expect(gate.vertical_passed).toBe(true);
    expect(gate.computed_total_cents).toBe(24500n);

    const report = runDiffEngine(docsWithCredit);
    expect(report.gross_overcharge_cents).toBe(5000n);
    expect(report.credited_offset_cents).toBe(5000n);
    expect(report.net_recoverable_cents).toBe(0n);
    expect(report.credit_memo_pairings).toHaveLength(1);
  });

  it("generates ready-to-send mailto: dispute emails with citations and undisputed release math", () => {
    const report = runDiffEngine(sampleInvoices as RawInvoiceDocument[]);
    const emails = emitDisputeEmails(report.anomalies, {
      buyerOrgName: "Harbor Bistro Group",
      apContactName: "Dana Reyes",
      apReplyToEmail: "ap@harborbistro.com"
    });

    expect(emails.length).toBe(7); // 7 invoices with anomalies (LTL-77388 and HVAC-412 each group 2 anomalies)
    const ltlEmail = emails.find((e) => e.invoice_number === "LTL-77388");
    expect(ltlEmail).toBeDefined();
    expect(ltlEmail?.disputed_amount_cents).toBe(17380n); // $38.80 + $135.00
    expect(ltlEmail?.undisputed_release_cents).toBe(122000n); // $1,393.80 - $173.80
    expect(ltlEmail?.mailto_url.startsWith("mailto:")).toBe(true);
    expect(ltlEmail?.text_body).toContain("PDF Page 1, Line 2");
    expect(ltlEmail?.text_body).toContain("PDF Page 1, Line 3");
    expect(ltlEmail?.text_body).toContain("$1,220.00");
  });

  it("enforces ZDR store=false on CACHE-ED2 miss and compiles template for deterministic reuse", async () => {
    const registry = new CacheEd2Registry();
    const unseenInvoiceText = [
      "Vendor: Horizon Paper Co",
      "Invoice #: HP-5501",
      "Invoice Date: 2026-11-15",
      "Account # 9988776655",
      "HP-100 Thermal Receipt Paper 50/1 EA 10 CS $42.00 $420.00",
      "Total Due: $420.00"
    ].join("\n");

    let capturedStoreFlag: boolean | null = null;
    let capturedRedactedText = "";

    const first = await registry.parseWithFallback(
      unseenInvoiceText,
      "horizon_paper_5501.pdf",
      async (req) => {
        capturedStoreFlag = req.store;
        capturedRedactedText = req.raw_text;
        return {
          zdr_verified: true,
          provider: "mock-zdr-parser",
          document: {
            invoice_id: "hp-5501",
            invoice_number: "HP-5501",
            vendor_name: "Horizon Paper Co",
            vertical: "staples",
            document_type: "INVOICE",
            invoice_date: "2026-11-15",
            total_stated: 420.0,
            lines: [
              {
                line_number: 1,
                line_type: "PRODUCT",
                vendor_sku: "HP-100",
                description: "Thermal Receipt Paper 50/1 EA",
                quantity: 10,
                billed_unit_price: 42.0,
                billed_extended: 420.0
              }
            ]
          }
        };
      }
    );

    expect(first.cache_hit).toBe(false);
    expect(first.zdr_used).toBe(true);
    expect(capturedStoreFlag).toBe(false);
    expect(capturedRedactedText).toContain("[REDACTED]");

    // Second invoice from same vendor hits CACHE-ED2 deterministically (zero ZDR call)
    const second = await registry.parseWithFallback(
      unseenInvoiceText.replace("HP-5501", "HP-5502"),
      "horizon_paper_5502.pdf",
      async () => {
        throw new Error("ZDR should not be called on CACHE-ED2 hit");
      }
    );

    expect(second.cache_hit).toBe(true);
    expect(second.zdr_used).toBe(false);
    expect(second.document.invoice_number).toBe("HP-5502");
  });
});
