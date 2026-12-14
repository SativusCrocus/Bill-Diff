import { normalizeInvoices, absBigInt } from "../normalizer";
import type { RawInvoiceDocument as Doc } from "../types";
export function density(selectableChars: number, pageCount: number) {
  if (pageCount < 1) throw Error("Empty PDF");
  return selectableChars / pageCount;
}
export function needsRescue(
  confidence: number,
  failures: number,
  lines: number,
) {
  return (
    !Number.isFinite(confidence) ||
    confidence < 82 ||
    lines === 0 ||
    failures / lines > 0.25
  );
}
export function badMath(doc: Doc) {
  const lines = normalizeInvoices([doc])[0].lines.filter(
    (l) => !["TAX", "DEDUCTION_OR_CREDIT"].includes(l.line_type),
  );
  return [
    lines.filter((l) => absBigInt(l.horizontal_delta_cents) > 5n).length,
    lines.length,
  ] as const;
}
export function limit(count: number, paid: boolean) {
  if (count > (paid ? 100 : 2))
    throw Error(
      paid
        ? "Use up to 100 invoices."
        : "Free scans cover two invoices per audit.",
    );
}
