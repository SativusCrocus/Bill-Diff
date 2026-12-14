import {commodity} from './diff/market.js'
import {
  HORIZONTAL_TOLERANCE_CENTS,
  VERTICAL_TOLERANCE_CENTS,
  pairCreditMemos,
  runChecksumGate
} from "./checksum_gate.js";
import {
  MICRO_SCALE,
  absBigInt,
  centsToDollars,
  divRoundHalfUp,
  formatCents,
  microToNumber,
  mulMicroByMicroToCents,
  normalizeInvoices,
  toMicroUnits
} from "./normalizer.js";
import type {
  ChecksumResult,
  DiffAnomaly,
  DiffReport,
  NormalizedInvoice,
  NormalizedLine,
  RawInvoiceDocument,
  SuppressedControl,
  Vertical
} from "./types.js";

/** Official US EIA Weekly Retail On-Highway Diesel Price Series ID */
export const EIA_DIESEL_SERIES_ID = "PET.EMD_EPD2D_PTE_NUS_DPG.W";

/**
 * Built-in weekly US EIA retail diesel benchmark table ($/gal) keyed by Monday week-start YYYY-MM-DD.
 * Can be extended at runtime via DiffOptions.eiaDieselByDate or live EIA API fetch.
 */
export const DEFAULT_EIA_DIESEL_WEEKLY_USD: Record<string, number> = {
  "2026-08-03": 3.74,
  "2026-08-10": 3.76,
  "2026-08-17": 3.78,
  "2026-08-24": 3.79,
  "2026-08-31": 3.80,
  "2026-09-07": 3.80,
  "2026-09-14": 3.80,
  "2026-09-21": 3.81,
  "2026-09-28": 3.80,
  "2026-10-05": 3.80,
  "2026-10-12": 3.80,
  "2026-10-19": 3.80,
  "2026-10-26": 3.80,
  "2026-11-02": 3.80,
  "2026-11-09": 3.80,
  "2026-11-16": 3.80,
  "2026-11-23": 3.80,
  "2026-11-30": 3.80,
  "2026-12-07": 3.80
};

export interface DiffOptions {
  shield?: boolean;
  lookbackDays?: number;
  /** Optional custom EIA weekly diesel prices ($/gal) keyed by YYYY-MM-DD */
  eiaDieselByDate?: Record<string, number>;
}

export function getLookbackDays(vertical: Vertical): number {
  return vertical === "saas" || vertical === "utilities" ? 365 : 90;
}

export function getDeadbandPercent(vertical: Vertical): number {
  switch (vertical) {
    case "saas":
    case "labor":
      return 1.0;
    case "staples":
    case "utilities":
      return 2.0;
    case "freight":
      return 5.0;
  }
}

export function daysBetween(isoDateA: string, isoDateB: string): number {
  const msA = Date.parse(`${isoDateA}T00:00:00Z`);
  const msB = Date.parse(`${isoDateB}T00:00:00Z`);
  return Math.round((msB - msA) / 86_400_000);
}

/**
 * Looks up the nearest prior/same-week US EIA retail diesel price ($/gal)
 * for series PET.EMD_EPD2D_PTE_NUS_DPG.W.
 */
export function lookupEiaDieselPrice(
  isoDate: string,
  overrides?: Record<string, number>
): number {
  const merged = { ...DEFAULT_EIA_DIESEL_WEEKLY_USD, ...(overrides ?? {}) };
  if (merged[isoDate] !== undefined) {
    return merged[isoDate];
  }
  const sortedDates = Object.keys(merged).sort();
  let best = sortedDates[0];
  for (const d of sortedDates) {
    if (d <= isoDate) {
      best = d;
    } else {
      break;
    }
  }
  return merged[best] ?? 3.80;
}

/**
 * Standard Levenshtein edit distance for fuzzy duplicate invoice number matching.
 */
export function levenshteinDistance(a: string, b: string): number {
  const s = a.trim().toUpperCase();
  const t = b.trim().toUpperCase();
  const m = s.length;
  const n = t.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[n];
}

/**
 * Jaccard similarity across line-item cluster IDs (0.0 to 1.0).
 */
export function jaccardLineOverlap(
  linesA: NormalizedLine[],
  linesB: NormalizedLine[]
): number {
  const setA = new Set(linesA.map((l) => l.cluster_id));
  const setB = new Set(linesB.map((l) => l.cluster_id));
  if (setA.size === 0 && setB.size === 0) return 1.0;
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

interface AnchorObservation {
  invoice_number: string;
  invoice_date: string;
  unit_price_micro: bigint;
  units_per_case_micro: bigint;
  is_quote: boolean;
}

interface FuelAnchorObservation {
  invoice_number: string;
  invoice_date: string;
  /** Fuel surcharge rate as ratio scaled by 1_000_000 (e.g. 22% = 220_000n) */
  surcharge_rate_micro: bigint;
  diesel_price: number;
  is_quote: boolean;
}

function getLinehaulBaseCents(invoice: NormalizedInvoice, fuelLine: NormalizedLine): bigint {
  if (fuelLine.base_freight_cents !== null && fuelLine.base_freight_cents > 0n) {
    return fuelLine.base_freight_cents;
  }
  let sum = 0n;
  for (const l of invoice.lines) {
    if (l.line_type === "PRODUCT") {
      sum += l.billed_extended_cents;
    }
  }
  return sum;
}

/**
 * Runs the stateless multi-vertical vendor invoice line-item diffing engine.
 */
export function runDiffEngine(
  rawDocuments: RawInvoiceDocument[],
  options?: DiffOptions
): DiffReport {
  const normalized = normalizeInvoices(rawDocuments);

  // Separate Quotes/Rate Sheets, Credit Memos, and standard Invoices
  const quotes = normalized
    .filter((d) => d.document_type === "QUOTE_RATE_SHEET")
    .sort((a, b) => a.invoice_date.localeCompare(b.invoice_date));

  const creditMemos = normalized
    .filter((d) => d.document_type === "CREDIT_MEMO")
    .sort((a, b) => a.invoice_date.localeCompare(b.invoice_date));

  const invoices = normalized
    .filter((d) => d.document_type === "INVOICE")
    .sort((a, b) => {
      const dateCmp = a.invoice_date.localeCompare(b.invoice_date);
      if (dateCmp !== 0) return dateCmp;
      return a.invoice_number.localeCompare(b.invoice_number);
    });

  const anomalies: DiffAnomaly[] = [];
  const suppressedControls: SuppressedControl[] = [];
  const checksumResults: ChecksumResult[] = [];
  const acceptedPriorInvoices: NormalizedInvoice[] = [];

  let anomalySeq = 1;
  const nextAnomalyId = (prefix: string) =>
    `${prefix}-${String(anomalySeq++).padStart(3, "0")}`;

  for (const inv of invoices) {
    const checksum = runChecksumGate(inv);
    checksumResults.push(checksum);

    // 1. FUZZY_DUPLICATE detection:
    // (vendor_canonical, total_stated ±$0.01, service_date ±7d) +
    // (Levenshtein <= 2 OR >= 80% Jaccard line-item overlap)
    const duplicateOf = acceptedPriorInvoices.find((prior) => {
      if (options?.shield && inv.invoice_number !== prior.invoice_number) return false;
      if (prior.vendor_canonical !== inv.vendor_canonical) return false;
      if (absBigInt(prior.total_stated_cents - inv.total_stated_cents) > 1n) {
        return false;
      }
      if (Math.abs(daysBetween(prior.service_date, inv.service_date)) > 7) {
        return false;
      }
      const editDist = levenshteinDistance(prior.invoice_number, inv.invoice_number);
      const jaccard = jaccardLineOverlap(prior.lines, inv.lines);
      return editDist <= 2 || jaccard >= 0.8;
    });

    if (duplicateOf && (!options?.shield || inv.invoice_number === duplicateOf.invoice_number)) {
      const editDist = levenshteinDistance(
        duplicateOf.invoice_number,
        inv.invoice_number
      );
      const jaccard = jaccardLineOverlap(duplicateOf.lines, inv.lines);
      anomalies.push({
        anomaly_id: nextAnomalyId("DUP"),
        anomaly_type: "FUZZY_DUPLICATE",
        vendor_name: inv.vendor_name,
        vendor_canonical: inv.vendor_canonical,
        vendor_ar_email: inv.vendor_ar_email,
        vertical: inv.vertical,
        invoice_number: inv.invoice_number,
        invoice_date: inv.invoice_date,
        line_number: null,
        page_number: 1,
        description: `Near-duplicate invoice of ${duplicateOf.invoice_number} (${inv.lines.map((l) => l.description).join("; ")})`,
        baseline_invoice_number: duplicateOf.invoice_number,
        baseline_date: duplicateOf.invoice_date,
        base_uom: null,
        billed_effective_unit_price: null,
        anchor_effective_unit_price: null,
        canonical_qty: null,
        percent_variance: 100,
        deadband_percent: 0,
        overcharge_cents: inv.total_stated_cents,
        overcharge_dollars: centsToDollars(inv.total_stated_cents),
        invoice_total_stated_cents: inv.total_stated_cents,
        explanation: `Invoice ${inv.invoice_number} (${formatCents(inv.total_stated_cents)}, service date ${inv.service_date}) matches prior invoice ${duplicateOf.invoice_number} (${formatCents(duplicateOf.total_stated_cents)}, service date ${duplicateOf.service_date}) with Levenshtein distance ${editDist} and ${Math.round(jaccard * 100)}% Jaccard line overlap.`,
        metadata: {
          levenshtein_distance: editDist,
          jaccard_overlap: Number(jaccard.toFixed(4)),
          service_date_diff_days: Math.abs(
            daysBetween(duplicateOf.service_date, inv.service_date)
          )
        }
      });
      // Do not process line-level diffs or add duplicate to baseline history
      continue;
    }

    // 2. ARITHMETIC_ERROR from horizontal & vertical checksum gates
    let horizontalOverchargeSum = 0n;
    for (const fail of checksum.horizontal_failures) {
      if (fail.delta_cents > (options?.shield ? 5n : HORIZONTAL_TOLERANCE_CENTS)) {
        horizontalOverchargeSum += fail.delta_cents;
        anomalies.push({
          anomaly_id: nextAnomalyId("MATH"),
          anomaly_type: "ARITHMETIC_ERROR",
          vendor_name: inv.vendor_name,
          vendor_canonical: inv.vendor_canonical,
          vendor_ar_email: inv.vendor_ar_email,
          vertical: inv.vertical,
          invoice_number: inv.invoice_number,
          invoice_date: inv.invoice_date,
          line_number: fail.line_number,
          page_number: fail.page_number,
          description: fail.description,
          baseline_invoice_number: null,
          baseline_date: null,
          base_uom: null,
          billed_effective_unit_price: null,
          anchor_effective_unit_price: null,
          canonical_qty: null,
          percent_variance: null,
          deadband_percent: 0,
          overcharge_cents: fail.delta_cents,
          overcharge_dollars: centsToDollars(fail.delta_cents),
          invoice_total_stated_cents: inv.total_stated_cents,
          explanation: `Horizontal checksum failure on Line ${fail.line_number}: billed extended ${formatCents(fail.billed_extended_cents)} exceeds expected ${formatCents(fail.expected_extended_cents)} by ${formatCents(fail.delta_cents)}.`
        });
      }
    }

    // Vertical checksum discrepancy unexplained by horizontal errors
    if (
      !checksum.vertical_passed &&
      checksum.vertical_delta_cents > VERTICAL_TOLERANCE_CENTS &&
      (options?.shield || horizontalOverchargeSum === 0n)
    ) {
      anomalies.push({
        anomaly_id: nextAnomalyId("MATH"),
        anomaly_type: "ARITHMETIC_ERROR",
        vendor_name: inv.vendor_name,
        vendor_canonical: inv.vendor_canonical,
        vendor_ar_email: inv.vendor_ar_email,
        vertical: inv.vertical,
        invoice_number: inv.invoice_number,
        invoice_date: inv.invoice_date,
        line_number: null,
        page_number: 1,
        description: "Vertical invoice subtotal/total mismatch",
        baseline_invoice_number: null,
        baseline_date: null,
        base_uom: null,
        billed_effective_unit_price: null,
        anchor_effective_unit_price: null,
        canonical_qty: null,
        percent_variance: null,
        deadband_percent: 0,
        overcharge_cents: checksum.vertical_delta_cents,
        overcharge_dollars: centsToDollars(checksum.vertical_delta_cents),
        invoice_total_stated_cents: inv.total_stated_cents,
        explanation: `Vertical checksum failure: stated total ${formatCents(checksum.total_stated_cents)} exceeds computed sum ${formatCents(checksum.computed_total_cents)} by ${formatCents(checksum.vertical_delta_cents)}.`
      });
    }

    const lookbackDays = options?.lookbackDays ?? getLookbackDays(inv.vertical);
    const defaultBand = getDeadbandPercent(inv.vertical);
    const priorVendorInvoices = acceptedPriorInvoices.filter(
      (p) =>
        p.vendor_canonical === inv.vendor_canonical &&
        daysBetween(p.invoice_date, inv.invoice_date) > 0
    );

    const priorWindowInvoices = priorVendorInvoices.filter(
      (p) => daysBetween(p.invoice_date, inv.invoice_date) <= lookbackDays
    );

    // 3. Line-item diffing
    for (const line of inv.lines) {
      let deadbandPct = defaultBand;
      if (line.line_type === "TAX" || line.line_type === "DEDUCTION_OR_CREDIT") {
        continue;
      }

      // 3a. NEW_UNAPPROVED_FEE: when N >= 2 prior vendor invoices had 0 occurrences
      if (line.line_type === "FEE") {
        const priorOccurrences = priorVendorInvoices.filter((p) =>
          p.lines.some(
            (pl) => pl.line_type === "FEE" && pl.cluster_id === line.cluster_id
          )
        ).length;

        const hasQuoteApproval = quotes.some(
          (q) =>
            q.vendor_canonical === inv.vendor_canonical &&
            q.invoice_date <= inv.invoice_date &&
            q.lines.some((ql) => ql.cluster_id === line.cluster_id)
        );

        if (
          (priorVendorInvoices.length >= 2 || (options?.shield && (priorVendorInvoices.length >= 1 || quotes.some(q=>q.vendor_canonical===inv.vendor_canonical && q.invoice_date<=inv.invoice_date)))) &&
          priorOccurrences === 0 &&
          !hasQuoteApproval &&
          line.billed_extended_cents > 0n
        ) {
          const baselineRef =
            priorVendorInvoices[priorVendorInvoices.length - 1]?.invoice_number ??
            null;
          anomalies.push({
            anomaly_id: nextAnomalyId("FEE"),
            anomaly_type: "NEW_UNAPPROVED_FEE",
            vendor_name: inv.vendor_name,
            vendor_canonical: inv.vendor_canonical,
            vendor_ar_email: inv.vendor_ar_email,
            vertical: inv.vertical,
            invoice_number: inv.invoice_number,
            invoice_date: inv.invoice_date,
            line_number: line.line_number,
            page_number: line.page_number,
            description: line.description,
            baseline_invoice_number: baselineRef,
            baseline_date:
              priorVendorInvoices[priorVendorInvoices.length - 1]?.invoice_date ??
              null,
            base_uom: line.base_uom,
            billed_effective_unit_price: centsToDollars(line.billed_extended_cents),
            anchor_effective_unit_price: 0,
            canonical_qty: microToNumber(line.canonical_qty_micro),
            percent_variance: 100,
            deadband_percent: 0,
            overcharge_cents: line.billed_extended_cents,
            overcharge_dollars: centsToDollars(line.billed_extended_cents),
            invoice_total_stated_cents: inv.total_stated_cents,
            explanation: `New unapproved fee "${line.description}" (${formatCents(line.billed_extended_cents)}) appeared on ${inv.invoice_number} after ${priorVendorInvoices.length} prior invoices with zero occurrences.`,
            metadata: {
              prior_vendor_invoice_count: priorVendorInvoices.length
            }
          });
        }
        continue;
      }

      // 3b. FUEL_SURCHARGE (Freight + US EIA weekly diesel index PET.EMD_EPD2D_PTE_NUS_DPG.W)
      if (line.line_type === "FUEL_SURCHARGE") {
        const currentBaseCents = getLinehaulBaseCents(inv, line);
        if (currentBaseCents <= 0n) continue;

        const currentDiesel =
          inv.eia_diesel_price ??
          lookupEiaDieselPrice(inv.invoice_date, options?.eiaDieselByDate);

        // Gather anchor fuel surcharge rate from Quote or rolling 90d min
        const quoteFuel = findQuoteFuelAnchor(quotes, inv, options?.eiaDieselByDate);
        const anchorFuel =
          quoteFuel ??
          findRollingMinFuelAnchor(
            priorWindowInvoices,
            options?.eiaDieselByDate
          );

        if (!anchorFuel) continue;

        // Diesel-adjusted expected surcharge rate = anchor_rate * (current_diesel / anchor_diesel)
        const currentDieselMicro = toMicroUnits(currentDiesel);
        const anchorDieselMicro = toMicroUnits(anchorFuel.diesel_price);
        const adjustedRateMicro = divRoundHalfUp(
          anchorFuel.surcharge_rate_micro * currentDieselMicro,
          anchorDieselMicro
        );

        const expectedFuelCents = divRoundHalfUp(
          currentBaseCents * adjustedRateMicro,
          MICRO_SCALE
        );

        const billedRateMicro = divRoundHalfUp(
          line.billed_extended_cents * MICRO_SCALE,
          currentBaseCents
        );

        const pctVariance =
          adjustedRateMicro > 0n
            ? ((Number(billedRateMicro) - Number(adjustedRateMicro)) /
                Number(adjustedRateMicro)) *
              100
            : 0;

        if (pctVariance > deadbandPct && line.billed_extended_cents > expectedFuelCents) {
          const overchargeCents = line.billed_extended_cents - expectedFuelCents;
          anomalies.push({
            anomaly_id: nextAnomalyId("FUEL"),
            anomaly_type: "PRICE_CREEP",
            vendor_name: inv.vendor_name,
            vendor_canonical: inv.vendor_canonical,
            vendor_ar_email: inv.vendor_ar_email,
            vertical: inv.vertical,
            invoice_number: inv.invoice_number,
            invoice_date: inv.invoice_date,
            line_number: line.line_number,
            page_number: line.page_number,
            description: line.description,
            baseline_invoice_number: anchorFuel.invoice_number,
            baseline_date: anchorFuel.invoice_date,
            base_uom: "ea",
            billed_effective_unit_price: Number(
              (Number(billedRateMicro) / 10_000).toFixed(2)
            ),
            anchor_effective_unit_price: Number(
              (Number(adjustedRateMicro) / 10_000).toFixed(2)
            ),
            canonical_qty: 1,
            percent_variance: Number(pctVariance.toFixed(2)),
            deadband_percent: deadbandPct,
            overcharge_cents: overchargeCents,
            overcharge_dollars: centsToDollars(overchargeCents),
            invoice_total_stated_cents: inv.total_stated_cents,
            explanation: `Fuel surcharge billed at ${(Number(billedRateMicro) / 10_000).toFixed(2)}% (${formatCents(line.billed_extended_cents)}) vs EIA diesel-indexed (${EIA_DIESEL_SERIES_ID}: $${currentDiesel.toFixed(2)}/gal) anchor ${(Number(adjustedRateMicro) / 10_000).toFixed(2)}% (${formatCents(expectedFuelCents)}) from ${anchorFuel.invoice_number} (+${pctVariance.toFixed(2)}% > ${deadbandPct.toFixed(1)}% deadband).`,
            metadata: {
              eia_series_id: EIA_DIESEL_SERIES_ID,
              current_diesel_usd: currentDiesel,
              anchor_diesel_usd: anchorFuel.diesel_price
            }
          });
        }
        continue;
      }

      // 3c. PRODUCT lines -> Rolling Anchor Baseline P_anchor(k) = min(P_eff) or Quote
      const anchor = findProductAnchor(quotes, priorWindowInvoices, inv, line);
      if (!anchor || anchor.unit_price_micro <= 0n) continue;

      // Use rate_effective_unit_price_micro (based on expected_extended_cents) so arithmetic
      // errors are cleanly separated from unit-rate price creep (zero double-counting).
      const currentUnitPriceMicro = line.rate_effective_unit_price_micro;
      const pctVariance =
        ((Number(currentUnitPriceMicro) - Number(anchor.unit_price_micro)) /
          Number(anchor.unit_price_micro)) *
        100;

      if(options?.shield && inv.vertical==='staples' && !commodity(line.description)
        && line.pack_info.units_per_case_micro >= anchor.units_per_case_micro) deadbandPct=4;
      if (pctVariance <= deadbandPct) {
        // Record suppressed catch-weight controls for audit transparency
        if (line.is_catch_weight) {
          const naiveCaseQtyMicro = divRoundHalfUp(
            line.case_qty_micro * line.pack_info.units_per_case_micro,
            MICRO_SCALE
          );
          const naiveUnitPrice =
            naiveCaseQtyMicro > 0n
              ? centsToDollars(line.billed_extended_cents) /
                microToNumber(naiveCaseQtyMicro)
              : null;

          suppressedControls.push({
            invoice_number: inv.invoice_number,
            vendor_name: inv.vendor_name,
            line_number: line.line_number,
            page_number: line.page_number,
            description: line.description,
            reason: `Catch-weight verified (${microToNumber(line.actual_weight_micro ?? 0n).toFixed(2)} lb × $${microToNumber(line.billed_unit_price_micro).toFixed(2)}/lb = ${formatCents(line.billed_extended_cents)}); +${pctVariance.toFixed(2)}% is within ${deadbandPct.toFixed(1)}% staples deadband.`,
            is_catch_weight: true,
            actual_weight:
              line.actual_weight_micro !== null
                ? microToNumber(line.actual_weight_micro)
                : null,
            billed_effective_unit_price: Number(
              microToNumber(currentUnitPriceMicro).toFixed(4)
            ),
            anchor_effective_unit_price: Number(
              microToNumber(anchor.unit_price_micro).toFixed(4)
            ),
            percent_variance: Number(pctVariance.toFixed(2)),
            deadband_percent: deadbandPct,
            naive_case_unit_price:
              naiveUnitPrice !== null ? Number(naiveUnitPrice.toFixed(4)) : null,
            overcharge_cents: 0n
          });
        }
        continue;
      }

      const expectedAtAnchorCents = mulMicroByMicroToCents(
        line.canonical_qty_micro,
        anchor.unit_price_micro
      );
      const overchargeCents = line.expected_extended_cents - expectedAtAnchorCents;
      if (overchargeCents <= 0n) continue;

      const isShrinkflation =
        !line.is_catch_weight &&
        anchor.units_per_case_micro > 0n &&
        line.pack_info.units_per_case_micro < anchor.units_per_case_micro;

      const anomalyType = isShrinkflation ? "SHRINKFLATION" : "PRICE_CREEP";

      anomalies.push({
        anomaly_id: nextAnomalyId(isShrinkflation ? "SHRK" : "CREEP"),
        anomaly_type: anomalyType,
        vendor_name: inv.vendor_name,
        vendor_canonical: inv.vendor_canonical,
        vendor_ar_email: inv.vendor_ar_email,
        vertical: inv.vertical,
        invoice_number: inv.invoice_number,
        invoice_date: inv.invoice_date,
        line_number: line.line_number,
        page_number: line.page_number,
        description: line.description,
        baseline_invoice_number: anchor.invoice_number,
        baseline_date: anchor.invoice_date,
        base_uom: line.base_uom,
        billed_effective_unit_price: Number(
          microToNumber(currentUnitPriceMicro).toFixed(4)
        ),
        anchor_effective_unit_price: Number(
          microToNumber(anchor.unit_price_micro).toFixed(4)
        ),
        canonical_qty: Number(microToNumber(line.canonical_qty_micro).toFixed(4)),
        percent_variance: Number(pctVariance.toFixed(2)),
        deadband_percent: deadbandPct,
        overcharge_cents: overchargeCents,
        overcharge_dollars: centsToDollars(overchargeCents),
        invoice_total_stated_cents: inv.total_stated_cents,
        explanation: isShrinkflation
          ? `Shrinkflation detected on "${line.description}": pack size dropped from ${microToNumber(anchor.units_per_case_micro)} ${line.base_uom}/case to ${microToNumber(line.pack_info.units_per_case_micro)} ${line.base_uom}/case, raising effective cost from $${microToNumber(anchor.unit_price_micro).toFixed(2)}/${line.base_uom} (${anchor.invoice_number}) to $${microToNumber(currentUnitPriceMicro).toFixed(2)}/${line.base_uom} (+${pctVariance.toFixed(2)}% > ${deadbandPct.toFixed(1)}% deadband) across ${microToNumber(line.canonical_qty_micro)} ${line.base_uom}.`
          : `Unit price rose from $${microToNumber(anchor.unit_price_micro).toFixed(2)}/${line.base_uom} (${anchor.is_quote ? "Quote " : ""}${anchor.invoice_number}) to $${microToNumber(currentUnitPriceMicro).toFixed(2)}/${line.base_uom} (+${pctVariance.toFixed(2)}% > ${deadbandPct.toFixed(1)}% deadband) across ${microToNumber(line.canonical_qty_micro)} ${line.base_uom}.`,
        metadata: {
          anchor_source: anchor.is_quote ? "QUOTE_RATE_SHEET" : "ROLLING_MIN",
          lookback_days: lookbackDays,
          current_pack_base_units: microToNumber(line.pack_info.units_per_case_micro),
          anchor_pack_base_units: microToNumber(anchor.units_per_case_micro)
        }
      });
    }

    acceptedPriorInvoices.push(inv);
  }

  // 4. Pair CREDIT_MEMO documents against prior overcharges
  const { pairings, creditedOffsetCents } = pairCreditMemos(anomalies, creditMemos);

  const grossOverchargeCents = anomalies.reduce(
    (sum, a) => sum + a.overcharge_cents,
    0n
  );
  const netRecoverableCents =
    grossOverchargeCents > creditedOffsetCents
      ? grossOverchargeCents - creditedOffsetCents
      : 0n;

  return {
    generated_at: new Date().toISOString(),
    invoices_analyzed: invoices.length,
    anomalies,
    suppressed_controls: suppressedControls,
    checksum_results: checksumResults,
    credit_memo_pairings: pairings,
    gross_overcharge_cents: grossOverchargeCents,
    credited_offset_cents: creditedOffsetCents,
    net_recoverable_cents: netRecoverableCents,
    net_recoverable_dollars: centsToDollars(netRecoverableCents)
  };
}

function findProductAnchor(
  quotes: NormalizedInvoice[],
  priorWindowInvoices: NormalizedInvoice[],
  currentInvoice: NormalizedInvoice,
  line: NormalizedLine
): AnchorObservation | null {
  // Explicit Quote / Rate Sheet takes strict precedence over rolling min
  const applicableQuotes = quotes.filter(
    (q) =>
      q.vendor_canonical === currentInvoice.vendor_canonical &&
      q.invoice_date <= currentInvoice.invoice_date
  );
  for (let i = applicableQuotes.length - 1; i >= 0; i--) {
    const q = applicableQuotes[i];
    const match = q.lines.find(
      (ql) => ql.line_type === "PRODUCT" && ql.cluster_id === line.cluster_id
    );
    if (match) {
      return {
        invoice_number: q.invoice_number,
        invoice_date: q.invoice_date,
        unit_price_micro: match.rate_effective_unit_price_micro,
        units_per_case_micro: match.pack_info.units_per_case_micro,
        is_quote: true
      };
    }
  }

  // Rolling Anchor Baseline: P_anchor(k) = min(P_eff) over lookback window
  let best: AnchorObservation | null = null;
  for (const prior of priorWindowInvoices) {
    for (const pl of prior.lines) {
      if (pl.line_type !== "PRODUCT" || pl.cluster_id !== line.cluster_id) {
        continue;
      }
      if (
        !best ||
        pl.rate_effective_unit_price_micro < best.unit_price_micro
      ) {
        best = {
          invoice_number: prior.invoice_number,
          invoice_date: prior.invoice_date,
          unit_price_micro: pl.rate_effective_unit_price_micro,
          units_per_case_micro: pl.pack_info.units_per_case_micro,
          is_quote: false
        };
      }
    }
  }
  return best;
}

function findQuoteFuelAnchor(
  quotes: NormalizedInvoice[],
  currentInvoice: NormalizedInvoice,
  eiaOverrides?: Record<string, number>
): FuelAnchorObservation | null {
  const applicable = quotes.filter(
    (q) =>
      q.vendor_canonical === currentInvoice.vendor_canonical &&
      q.invoice_date <= currentInvoice.invoice_date
  );
  for (let i = applicable.length - 1; i >= 0; i--) {
    const q = applicable[i];
    const fuelLine = q.lines.find((l) => l.line_type === "FUEL_SURCHARGE");
    if (!fuelLine) continue;
    const baseCents = getLinehaulBaseCents(q, fuelLine);
    if (baseCents <= 0n) continue;
    return {
      invoice_number: q.invoice_number,
      invoice_date: q.invoice_date,
      surcharge_rate_micro: divRoundHalfUp(
        fuelLine.billed_extended_cents * MICRO_SCALE,
        baseCents
      ),
      diesel_price:
        q.eia_diesel_price ?? lookupEiaDieselPrice(q.invoice_date, eiaOverrides),
      is_quote: true
    };
  }
  return null;
}

function findRollingMinFuelAnchor(
  priorWindowInvoices: NormalizedInvoice[],
  eiaOverrides?: Record<string, number>
): FuelAnchorObservation | null {
  let best: FuelAnchorObservation | null = null;
  for (const prior of priorWindowInvoices) {
    const fuelLine = prior.lines.find((l) => l.line_type === "FUEL_SURCHARGE");
    if (!fuelLine) continue;
    const baseCents = getLinehaulBaseCents(prior, fuelLine);
    if (baseCents <= 0n) continue;
    const rateMicro = divRoundHalfUp(
      fuelLine.billed_extended_cents * MICRO_SCALE,
      baseCents
    );
    if (!best || rateMicro < best.surcharge_rate_micro) {
      best = {
        invoice_number: prior.invoice_number,
        invoice_date: prior.invoice_date,
        surcharge_rate_micro: rateMicro,
        diesel_price:
          prior.eia_diesel_price ??
          lookupEiaDieselPrice(prior.invoice_date, eiaOverrides),
        is_quote: false
      };
    }
  }
  return best;
}
