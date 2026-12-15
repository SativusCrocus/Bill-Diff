import type { RawInvoiceDocument as Doc, DiffAnomaly } from "../types";
import { runDiffEngine } from "../diff_engine";
import { normalizeInvoices, formatCents, absBigInt } from "../normalizer";
import { runChecksumGate } from "../checksum_gate";

export type Plan = "free" | "pro" | "partner" | "pause";
export type Finding = {
  kind: string;
  amber: boolean;
  cents: number;
  gross: number;
  vendor: string;
  invoice: string;
  sku: string;
  description: string;
  evidence: string;
  line: number | null;
  page: number;
  baseline: string | null;
  percent: number;
  checksum: boolean;
  date: string;
};
import { commodity } from "./market";
export function alertable(f: Finding) {
  return f.cents > 0 && (f.cents > 1500 || f.percent > 3);
}
export function shield(input: Doc[], annual = false) {
  const docs = input.map((doc) => ({
    ...doc,
    lines: doc.lines.map((l) =>
      /\b(rebate|allowance)s?\b/i.test(l.description)
        ? { ...l, line_type: "DEDUCTION_OR_CREDIT" as const }
        : l,
    ),
  }));
  const normalized = normalizeInvoices(docs);
  const report = runDiffEngine(docs, {
    shield: true,
    lookbackDays: annual ? 365 : undefined,
  });
  const findings: Finding[] = [];
  const badges = report.suppressed_controls.filter(
    (c) =>
      c.is_catch_weight && c.actual_weight && Math.abs(c.percent_variance) <= 2,
  ).length;
  let verified = true;
  for (const inv of normalized) {
    if (inv.document_type !== "INVOICE") continue;
    const gate = runChecksumGate(inv);
    const checksum =
      gate.horizontal_failures.every((f) => absBigInt(f.delta_cents) <= 5n) &&
      absBigInt(gate.vertical_delta_cents) <= 5n;
    verified &&= checksum;
    const add = (
      kind: string,
      n: number | null,
      cents: number,
      evidence: string,
      a?: DiffAnomaly,
    ) => {
      const l = inv.lines.find((l) => l.line_number === n);
      const description = l?.description ?? a?.description ?? "Invoice total";
      const amber = kind === "PRICE_CREEP" && commodity(description);

      if ((kind === "ARITHMETIC_ERROR" && cents <= 5) || cents <= 0) return;
      findings.push({
        kind,
        amber,
        cents,
        gross: cents,
        vendor: inv.vendor_name,
        invoice: inv.invoice_number,
        sku: l?.vendor_sku ?? "",
        description,
        evidence,
        line: n,
        page: l?.page_number ?? 1,
        baseline: a?.baseline_invoice_number ?? null,
        percent:
          a?.percent_variance ??
          (100 * cents) / Math.max(1, Number(inv.total_stated_cents)),
        checksum,
        date: inv.invoice_date,
      });
    };
    const anomalies = report.anomalies.filter(
      (a) =>
        a.invoice_number === inv.invoice_number &&
        a.vendor_name === inv.vendor_name &&
        a.invoice_date === inv.invoice_date,
    );
    const seen = new Map<string, number>(),
      duplicates = new Set<number>();
    for (const l of inv.lines) {
      if (l.line_type !== "PRODUCT" || l.billed_extended_cents <= 0n) continue;
      const key = [
        l.vendor_sku,
        l.description.trim().toLowerCase(),
        l.canonical_qty_micro,
        l.billed_unit_price_micro,
        l.billed_extended_cents,
      ].join("|");
      if (seen.has(key)) {
        duplicates.add(l.line_number);
        add(
          "DUPLICATE_LINE",
          l.line_number,
          Number(l.billed_extended_cents),
          "Same item, quantity, price and extension as line " +
            seen.get(key) +
            ". Confirm the delivery count.",
        );
      } else seen.set(key, l.line_number);
    }
    for (const a of anomalies) {
      if (a.line_number !== null && duplicates.has(a.line_number)) continue;
      add(
        a.anomaly_type,
        a.line_number,
        Number(a.overcharge_cents),
        a.explanation,
        a,
      );
    }
  }
  const credits = normalized
    .filter((i) => i.document_type === "CREDIT_MEMO")
    .map((m) => {
      let remaining = Math.abs(Number(m.total_stated_cents));
      const matches = findings.filter(
        (f) =>
          f.vendor === m.vendor_name &&
          f.date <= m.invoice_date &&
          f.cents > 0 &&
          (m.referenced_invoice_number
            ? f.invoice === m.referenced_invoice_number
            : f.cents === remaining),
      );
      if (m.referenced_invoice_number || matches.length === 1)
        for (const f of matches) {
          const used = Math.min(f.cents, remaining);
          remaining -= used;
          f.cents -= used;
          if (used)
            f.evidence +=
              " Less credit " +
              m.invoice_number +
              " of " +
              formatCents(BigInt(used)) +
              ".";
        }
      return { invoice: m.invoice_number, vendor: m.vendor_name, remaining };
    });
  const rows = findings
    .filter((f) => f.cents > 0)
    .sort((a, b) => b.cents - a.cents);
  return {
    rows,
    credits,
    badges,
    verified,
    total: rows.reduce((s, f) => s + f.cents, 0),
    count: report.invoices_analyzed,
  };
}
export type Audit = ReturnType<typeof shield> & {
  handwritten?: boolean;
  sample?: boolean;
  publicExample?: boolean;
};
export function present(a: Audit, plan: Plan) {
  if (plan === "partner" || plan === "pro") return { ...a, plan };
  return {
    count: a.count,
    sample: a.sample,
    publicExample: a.publicExample,
    handwritten: a.handwritten,
    badges: a.badges,
    plan,
    rows: a.rows.map((r, i) =>
      i === 1 ? r : { locked: true, amber: r.amber },
    ),
  };
}
export function memo(rows: Finding[], ref: string, includeAmber = false) {
  const lines = rows.filter((f) => !f.amber || includeAmber);
  if (
    !lines.length ||
    lines.some(
      (l) => l.vendor !== lines[0].vendor || l.invoice !== lines[0].invoice,
    )
  )
    throw Error("Select verified items from one invoice.");
  return [
    "Hello Accounts Receivable,",
    "",
    "Please review invoice " + lines[0].invoice + " against your records.",
    ...lines.map(
      (f) =>
        "Line " +
        (f.line ?? "total") +
        " · " +
        f.description +
        " · " +
        formatCents(BigInt(f.cents)) +
        "\n" +
        f.evidence,
    ),
    "",
    "Please confirm the agreed terms and issue a credit memo if appropriate.",
    "Thank you.",
    "",
    "(Ref #BD-" +
      ref +
      " · Local Checksum " +
      (lines.every((f) => f.checksum) ? "OK" : "REVIEW") +
      ")",
  ].join("\n");
}
