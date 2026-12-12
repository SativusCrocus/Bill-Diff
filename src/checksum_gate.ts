import { absBigInt } from "./normalizer.js";
import type {
  ChecksumResult,
  CreditMemoPairing,
  DiffAnomaly,
  HorizontalGateFailure,
  NormalizedInvoice
} from "./types.js";

/** Strict horizontal checksum tolerance: <= $0.02 (2 cents) */
export const HORIZONTAL_TOLERANCE_CENTS = 2n;

/** Strict vertical checksum tolerance: <= $0.05 (5 cents) */
export const VERTICAL_TOLERANCE_CENTS = 5n;

/**
 * Runs strict horizontal and vertical checksum gates on a normalized invoice:
 * - Horizontal: |Billed_Ext - Expected_Ext| <= $0.02
 * - Vertical: |Sum(Products) + Sum(Fees) + Tax - Sum(Deductions) - Total_Stated| <= $0.05
 */
export function runChecksumGate(invoice: NormalizedInvoice): ChecksumResult {
  const horizontalFailures: HorizontalGateFailure[] = [];

  let productsSumCents = 0n;
  let feesSumCents = 0n;
  let lineTaxSumCents = 0n;
  let deductionsSumCents = 0n;

  for (const line of invoice.lines) {
    if (line.line_type === "DEDUCTION_OR_CREDIT") {
      deductionsSumCents += absBigInt(line.billed_extended_cents);
      continue;
    }

    if (line.line_type === "TAX") {
      lineTaxSumCents += line.billed_extended_cents;
      continue;
    }

    if (line.line_type === "PRODUCT") {
      productsSumCents += line.billed_extended_cents;
    } else if (line.line_type === "FEE" || line.line_type === "FUEL_SURCHARGE") {
      feesSumCents += line.billed_extended_cents;
    }

    // Horizontal gate check on priced product/fee lines
    if (absBigInt(line.horizontal_delta_cents) > HORIZONTAL_TOLERANCE_CENTS) {
      horizontalFailures.push({
        invoice_number: invoice.invoice_number,
        line_number: line.line_number,
        page_number: line.page_number,
        description: line.description,
        billed_extended_cents: line.billed_extended_cents,
        expected_extended_cents: line.expected_extended_cents,
        delta_cents: line.horizontal_delta_cents
      });
    }
  }

  const taxSumCents = lineTaxSumCents > 0n ? lineTaxSumCents : invoice.tax_cents;
  const computedTotalCents =
    productsSumCents + feesSumCents + taxSumCents - deductionsSumCents;
  const verticalDeltaCents = invoice.total_stated_cents - computedTotalCents;

  return {
    invoice_number: invoice.invoice_number,
    horizontal_passed: horizontalFailures.length === 0,
    vertical_passed: absBigInt(verticalDeltaCents) <= VERTICAL_TOLERANCE_CENTS,
    horizontal_failures: horizontalFailures,
    products_sum_cents: productsSumCents,
    fees_sum_cents: feesSumCents,
    tax_sum_cents: taxSumCents,
    deductions_sum_cents: deductionsSumCents,
    computed_total_cents: computedTotalCents,
    total_stated_cents: invoice.total_stated_cents,
    vertical_delta_cents: verticalDeltaCents
  };
}

/**
 * Pairs CREDIT_MEMO documents against prior flagged overcharges by vendor + referenced invoice
 * (or exact amount match when referenced invoice is omitted).
 */
export function pairCreditMemos(
  anomalies: DiffAnomaly[],
  creditMemos: NormalizedInvoice[]
): { pairings: CreditMemoPairing[]; creditedOffsetCents: bigint } {
  const pairings: CreditMemoPairing[] = [];
  let creditedOffsetCents = 0n;
  const consumedAnomalyIds = new Set<string>();

  for (const memo of creditMemos) {
    const creditCents = absBigInt(memo.total_stated_cents);
    if (creditCents === 0n) continue;

    // 1. Try exact match on vendor_canonical + referenced_invoice_number
    let matched = anomalies.find(
      (a) =>
        !consumedAnomalyIds.has(a.anomaly_id) &&
        a.vendor_canonical === memo.vendor_canonical &&
        memo.referenced_invoice_number !== undefined &&
        a.invoice_number.toLowerCase() ===
          memo.referenced_invoice_number.toLowerCase()
    );

    // 2. Fallback: match vendor_canonical + exact overcharge amount (within $0.05)
    if (!matched) {
      matched = anomalies.find(
        (a) =>
          !consumedAnomalyIds.has(a.anomaly_id) &&
          a.vendor_canonical === memo.vendor_canonical &&
          absBigInt(a.overcharge_cents - creditCents) <= VERTICAL_TOLERANCE_CENTS
      );
    }

    if (matched) {
      const applied =
        creditCents > matched.overcharge_cents
          ? matched.overcharge_cents
          : creditCents;
      consumedAnomalyIds.add(matched.anomaly_id);
      creditedOffsetCents += applied;
      pairings.push({
        credit_memo_number: memo.invoice_number,
        vendor_canonical: memo.vendor_canonical,
        referenced_invoice_number:
          memo.referenced_invoice_number ?? matched.invoice_number,
        credit_amount_cents: applied,
        applied_to_anomaly_id: matched.anomaly_id
      });
    } else {
      pairings.push({
        credit_memo_number: memo.invoice_number,
        vendor_canonical: memo.vendor_canonical,
        referenced_invoice_number: memo.referenced_invoice_number ?? "UNMATCHED",
        credit_amount_cents: creditCents,
        applied_to_anomaly_id: null
      });
    }
  }

  return { pairings, creditedOffsetCents };
}
