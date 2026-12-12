import type {
  CanonicalUom,
  NormalizedInvoice,
  NormalizedLine,
  ParsedPackSize,
  RawInvoiceDocument,
  RawInvoiceLine
} from "./types.js";

export const MICRO_SCALE = 1_000_000n;
export const CENTS_SCALE = 100n;
const TEN_POW_10 = 10_000_000_000n;

/**
 * Compound pack-size regex parser matching forms like:
 * "6/5 LB", "4 / 5 LB", "2/15 #", "12/16 OZ", "4/1 GAL", "6/1 QT", "1/1 SEAT", "1/1 KW", "1/1 HR"
 */
export const COMPOUND_PACK_REGEX =
  /(\d+)\s*\/\s*(\d+(?:\.\d+)?)\s*(LB|#|OZ|GAL|QT|EA|CT|KWH|KW|HR|MO|SEAT)(?=$|[\s,.;:)\]-])/i;

const SINGLE_PACK_REGEX =
  /(?:^|[\s(])(\d+(?:\.\d+)?)\s*(LB|#|OZ|GAL|QT|EA|CT|KWH|KW|HR|MO|SEAT)(?=$|[\s,.;:)\]-])/i;

const CORPORATE_SUFFIXES = new Set([
  "inc",
  "incorporated",
  "llc",
  "ltd",
  "limited",
  "corp",
  "corporation",
  "co",
  "company",
  "services",
  "service",
  "group",
  "holdings",
  "solutions",
  "distribution",
  "distributors",
  "foods",
  "foodservice"
]);

const DESCRIPTION_STOPWORDS = new Set([
  "case",
  "cs",
  "bx",
  "box",
  "pk",
  "pack",
  "bag",
  "ctn",
  "carton",
  "lb",
  "lbs",
  "oz",
  "gal",
  "qt",
  "ea",
  "ct",
  "kw",
  "kwh",
  "hr",
  "hrs",
  "mo",
  "seat",
  "seats",
  "of",
  "the",
  "and",
  "for",
  "per",
  "with",
  "in"
]);

/**
 * Exact decimal string/number to fixed-point BigInt at 10^decimals with half-away-from-zero rounding.
 */
export function parseDecimalToScale(value: number | string, decimals: number): bigint {
  const raw = typeof value === "number" ? value.toFixed(decimals + 4) : value.trim();
  const normalized = raw.replace(/[$,\s]/g, "");
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(normalized)) {
    throw new Error(`Invalid decimal value: "${value}"`);
  }
  const negative = normalized.startsWith("-");
  const unsigned = normalized.replace(/^[+-]/, "");
  const [intPart, fracPart = ""] = unsigned.split(".");
  const padded = fracPart.padEnd(decimals + 1, "0");
  const keptFrac = padded.slice(0, decimals);
  const roundDigit = Number(padded[decimals] ?? "0");
  let scaled = BigInt(intPart + keptFrac);
  if (roundDigit >= 5) {
    scaled += 1n;
  }
  return negative ? -scaled : scaled;
}

export function toCents(value: number | string): bigint {
  return parseDecimalToScale(value, 2);
}

export function toMicroUnits(value: number | string): bigint {
  return parseDecimalToScale(value, 6);
}

export function centsToDollars(cents: bigint): number {
  return Number(cents) / 100;
}

export function microToNumber(micro: bigint): number {
  return Number(micro) / 1_000_000;
}

export function absBigInt(value: bigint): bigint {
  return value < 0n ? -value : value;
}

export function formatCents(cents: bigint): string {
  const negative = cents < 0n;
  const abs = absBigInt(cents);
  const dollars = abs / 100n;
  const rem = (abs % 100n).toString().padStart(2, "0");
  const withCommas = dollars.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}$${withCommas}.${rem}`;
}

export function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) {
    throw new Error("Division by zero in fixed-point arithmetic");
  }
  const negative = (numerator < 0n) !== (denominator < 0n);
  const num = absBigInt(numerator);
  const den = absBigInt(denominator);
  const quotient = num / den;
  const remainder = num % den;
  const rounded = remainder * 2n >= den ? quotient + 1n : quotient;
  return negative ? -rounded : rounded;
}

/**
 * Multiplies quantity (10^-6) by unit price (10^-6 USD) -> exact cents (10^-2 USD).
 */
export function mulMicroByMicroToCents(qtyMicro: bigint, unitPriceMicro: bigint): bigint {
  return divRoundHalfUp(qtyMicro * unitPriceMicro, TEN_POW_10);
}

/**
 * Divides extended cents (10^-2 USD) by quantity (10^-6) -> micro-dollars per base unit (10^-6 USD).
 */
export function divCentsByMicroToMicroPrice(cents: bigint, qtyMicro: bigint): bigint {
  if (qtyMicro === 0n) return 0n;
  return divRoundHalfUp(cents * TEN_POW_10, qtyMicro);
}

/**
 * Maps raw unit tokens into canonical base units and conversion factors (scaled by 10^6).
 */
export function mapUnitToCanonical(rawUom: string): {
  base_uom: CanonicalUom;
  factor_micro: bigint;
} {
  const token = rawUom.trim().toUpperCase();
  switch (token) {
    case "LB":
    case "LBS":
    case "#":
      return { base_uom: "lb", factor_micro: 1_000_000n };
    case "OZ":
      return { base_uom: "lb", factor_micro: 62_500n }; // 1/16 lb
    case "GAL":
      return { base_uom: "gal", factor_micro: 1_000_000n };
    case "QT":
      return { base_uom: "gal", factor_micro: 250_000n }; // 1/4 gal
    case "HR":
    case "HRS":
    case "HOUR":
    case "HOURS":
      return { base_uom: "hr", factor_micro: 1_000_000n };
    case "SEAT":
    case "SEATS":
    case "SEAT_MO":
    case "MO":
    case "MONTH":
      return { base_uom: "seat_mo", factor_micro: 1_000_000n };
    case "KW":
    case "KWH":
      return { base_uom: "kw", factor_micro: 1_000_000n };
    case "EA":
    case "EACH":
    case "CT":
    case "CS":
    case "CASE":
    default:
      return { base_uom: "ea", factor_micro: 1_000_000n };
  }
}

/**
 * Parses compound pack size (e.g. "6/5 LB" -> 30 lb) or single pack size from pack_size or description.
 */
export function parsePackSize(
  packSizeText: string | undefined,
  description: string,
  fallbackUom?: string
): ParsedPackSize {
  const candidates = [packSizeText ?? "", description];
  for (const text of candidates) {
    const match = COMPOUND_PACK_REGEX.exec(text);
    if (match) {
      const packCount = Number.parseInt(match[1], 10);
      const packSize = Number.parseFloat(match[2]);
      const rawUom = match[3].toUpperCase();
      const { base_uom, factor_micro } = mapUnitToCanonical(rawUom);
      const packSizeMicro = toMicroUnits(match[2]);
      const totalMicro = divRoundHalfUp(
        BigInt(packCount) * packSizeMicro * factor_micro,
        MICRO_SCALE
      );
      return {
        pack_count: packCount,
        pack_size: packSize,
        raw_uom: rawUom,
        base_uom,
        units_per_case_micro: totalMicro,
        is_compound: true,
        matched_text: match[0]
      };
    }
  }

  for (const text of candidates) {
    const single = SINGLE_PACK_REGEX.exec(text);
    if (single) {
      const packSize = Number.parseFloat(single[1]);
      const rawUom = single[2].toUpperCase();
      const { base_uom, factor_micro } = mapUnitToCanonical(rawUom);
      const packSizeMicro = toMicroUnits(single[1]);
      const totalMicro = divRoundHalfUp(packSizeMicro * factor_micro, MICRO_SCALE);
      return {
        pack_count: 1,
        pack_size: packSize,
        raw_uom: rawUom,
        base_uom,
        units_per_case_micro: totalMicro,
        is_compound: false,
        matched_text: single[0].trim()
      };
    }
  }

  const fallback = mapUnitToCanonical(fallbackUom ?? "EA");
  return {
    pack_count: 1,
    pack_size: 1,
    raw_uom: (fallbackUom ?? "EA").toUpperCase(),
    base_uom: fallback.base_uom,
    units_per_case_micro: fallback.factor_micro,
    is_compound: false,
    matched_text: null
  };
}

export function canonicalizeVendor(vendorName: string): string {
  const tokens = vendorName
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 0 && !CORPORATE_SUFFIXES.has(t));
  return tokens.join("_") || vendorName.toLowerCase().trim();
}

/**
 * Strips pack-size expressions, numeric sizes, and packaging noise from descriptions
 * so SKU-changed shrinkflation lines cluster with their baseline item.
 */
export function stripDescriptionTokens(description: string): string {
  const cleaned = description
    .replace(new RegExp(COMPOUND_PACK_REGEX.source, "gi"), " ")
    .replace(new RegExp(SINGLE_PACK_REGEX.source, "gi"), " ")
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ");

  const tokens = Array.from(
    new Set(
      cleaned
        .split(/\s+/)
        .filter((t) => t.length >= 2 && !DESCRIPTION_STOPWORDS.has(t))
    )
  ).sort();

  return tokens.join("_");
}

/**
 * Union-Find registry for dual-key SKU-resilient item clustering:
 * Key 1: (vendor_canonical, vendor_sku)
 * Key 2: (vendor_canonical, stripped_description_tokens, base_uom)
 */
export class ItemClusterRegistry {
  private parent = new Map<string, string>();

  private find(key: string): string {
    if (!this.parent.has(key)) {
      this.parent.set(key, key);
      return key;
    }
    let root = key;
    while (this.parent.get(root) !== root) {
      root = this.parent.get(root)!;
    }
    let curr = key;
    while (curr !== root) {
      const next = this.parent.get(curr)!;
      this.parent.set(curr, root);
      curr = next;
    }
    return root;
  }

  private union(a: string, b: string): string {
    const rootA = this.find(a);
    const rootB = this.find(b);
    if (rootA === rootB) return rootA;
    // Prefer deterministic lexicographical root (desc key first for readability)
    const [canonical, child] = rootA < rootB ? [rootA, rootB] : [rootB, rootA];
    this.parent.set(child, canonical);
    return canonical;
  }

  register(skuKey: string | null, descKey: string): string {
    if (skuKey) {
      return this.union(descKey, skuKey);
    }
    return this.find(descKey);
  }

  resolve(skuKey: string | null, descKey: string): string {
    if (skuKey && this.parent.has(skuKey)) {
      return this.find(skuKey);
    }
    return this.find(descKey);
  }
}

export function normalizeLine(
  vendorCanonical: string,
  line: RawInvoiceLine,
  clusterRegistry: ItemClusterRegistry
): NormalizedLine {
  const packInfo = parsePackSize(line.pack_size, line.description, line.uom);
  const caseQtyMicro = toMicroUnits(line.quantity);
  const billedUnitPriceMicro = toMicroUnits(line.billed_unit_price);
  const billedExtendedCents = toCents(line.billed_extended);

  // Catch-Weight disambiguator:
  // Test |Actual_Weight * Billed_Unit_Price - Billed_Extended| <= $0.02 BEFORE falling back
  // to Case_Qty * Pack_Count * Pack_Size.
  let isCatchWeight = false;
  let actualWeightMicro: bigint | null = null;
  let canonicalQtyMicro: bigint;
  let expectedExtendedCents: bigint;

  if (typeof line.actual_weight === "number" && line.actual_weight > 0) {
    const rawWeightMicro = toMicroUnits(line.actual_weight);
    const weightUom = mapUnitToCanonical(line.actual_weight_uom ?? "LB");
    const canonicalWeightMicro = divRoundHalfUp(
      rawWeightMicro * weightUom.factor_micro,
      MICRO_SCALE
    );
    const catchWeightExpected = mulMicroByMicroToCents(
      canonicalWeightMicro,
      billedUnitPriceMicro
    );
    if (absBigInt(catchWeightExpected - billedExtendedCents) <= 2n) {
      isCatchWeight = true;
      actualWeightMicro = canonicalWeightMicro;
      canonicalQtyMicro = canonicalWeightMicro;
      expectedExtendedCents = catchWeightExpected;
    } else {
      actualWeightMicro = canonicalWeightMicro;
      canonicalQtyMicro = divRoundHalfUp(
        caseQtyMicro * packInfo.units_per_case_micro,
        MICRO_SCALE
      );
      expectedExtendedCents = resolveStandardExpectedCents(
        line.price_basis ?? "AUTO",
        caseQtyMicro,
        canonicalQtyMicro,
        billedUnitPriceMicro,
        billedExtendedCents,
        packInfo.is_compound
      );
    }
  } else {
    canonicalQtyMicro = divRoundHalfUp(
      caseQtyMicro * packInfo.units_per_case_micro,
      MICRO_SCALE
    );
    expectedExtendedCents = resolveStandardExpectedCents(
      line.price_basis ?? "AUTO",
      caseQtyMicro,
      canonicalQtyMicro,
      billedUnitPriceMicro,
      billedExtendedCents,
      packInfo.is_compound
    );
  }

  const horizontalDeltaCents = billedExtendedCents - expectedExtendedCents;
  const effectiveUnitPriceMicro = divCentsByMicroToMicroPrice(
    billedExtendedCents,
    canonicalQtyMicro
  );
  const rateEffectiveUnitPriceMicro = divCentsByMicroToMicroPrice(
    expectedExtendedCents,
    canonicalQtyMicro
  );

  const strippedTokens = stripDescriptionTokens(line.description);
  const normalizedSku = line.vendor_sku ? line.vendor_sku.trim().toLowerCase() : null;
  const skuClusterKey = normalizedSku
    ? `${vendorCanonical}::sku::${normalizedSku}`
    : null;
  const descClusterKey = `${vendorCanonical}::desc::${strippedTokens}::${packInfo.base_uom}`;
  const clusterId = clusterRegistry.register(skuClusterKey, descClusterKey);

  return {
    line_number: line.line_number,
    page_number: line.page_number ?? 1,
    line_type: line.line_type,
    vendor_canonical: vendorCanonical,
    vendor_sku: line.vendor_sku ?? null,
    description: line.description,
    stripped_description_tokens: strippedTokens,
    base_uom: isCatchWeight ? "lb" : packInfo.base_uom,
    sku_cluster_key: skuClusterKey,
    desc_cluster_key: descClusterKey,
    cluster_id: clusterId,
    case_qty_micro: caseQtyMicro,
    pack_info: packInfo,
    is_catch_weight: isCatchWeight,
    actual_weight_micro: actualWeightMicro,
    canonical_qty_micro: canonicalQtyMicro,
    billed_unit_price_micro: billedUnitPriceMicro,
    billed_extended_cents: billedExtendedCents,
    expected_extended_cents: expectedExtendedCents,
    horizontal_delta_cents: horizontalDeltaCents,
    effective_unit_price_micro: effectiveUnitPriceMicro,
    rate_effective_unit_price_micro: rateEffectiveUnitPriceMicro,
    base_freight_cents:
      typeof line.base_freight_amount === "number"
        ? toCents(line.base_freight_amount)
        : null
  };
}

function resolveStandardExpectedCents(
  priceBasis: "CASE" | "BASE_UNIT" | "AUTO",
  caseQtyMicro: bigint,
  canonicalQtyMicro: bigint,
  billedUnitPriceMicro: bigint,
  billedExtendedCents: bigint,
  isCompoundPack: boolean
): bigint {
  const caseExpected = mulMicroByMicroToCents(caseQtyMicro, billedUnitPriceMicro);
  const baseExpected = mulMicroByMicroToCents(canonicalQtyMicro, billedUnitPriceMicro);

  if (priceBasis === "CASE") return caseExpected;
  if (priceBasis === "BASE_UNIT") return baseExpected;

  const caseErr = absBigInt(caseExpected - billedExtendedCents);
  const baseErr = absBigInt(baseExpected - billedExtendedCents);

  if (caseErr <= 2n) return caseExpected;
  if (baseErr <= 2n) return baseExpected;
  return isCompoundPack ? caseExpected : baseExpected;
}

export function normalizeInvoices(
  docs: RawInvoiceDocument[]
): NormalizedInvoice[] {
  const clusterRegistry = new ItemClusterRegistry();

  // Pass 1: register all lines into Union-Find so SKU-changed items merge across all invoices
  const intermediate = docs.map((doc) => {
    const vendorCanonical = canonicalizeVendor(doc.vendor_name);
    const lines = doc.lines.map((line) =>
      normalizeLine(vendorCanonical, line, clusterRegistry)
    );
    return {
      invoice_id: doc.invoice_id,
      invoice_number: doc.invoice_number,
      vendor_name: doc.vendor_name,
      vendor_canonical: vendorCanonical,
      vendor_ar_email:
        doc.vendor_ar_email ?? `ar@${vendorCanonical.replace(/_/g, "")}.com`,
      vertical: doc.vertical,
      document_type: doc.document_type,
      invoice_date: doc.invoice_date,
      service_date: doc.service_date ?? doc.invoice_date,
      due_date: doc.due_date,
      total_stated_cents: toCents(doc.total_stated),
      tax_cents: toCents(doc.tax_amount ?? 0),
      referenced_invoice_number: doc.referenced_invoice_number,
      eia_diesel_price: doc.eia_diesel_price,
      source_filename: doc.source_filename,
      lines
    };
  });

  // Pass 2: resolve final canonical cluster_id after all unions complete
  for (const inv of intermediate) {
    for (const line of inv.lines) {
      line.cluster_id = clusterRegistry.resolve(
        line.sku_cluster_key,
        line.desc_cluster_key
      );
    }
  }

  return intermediate;
}
