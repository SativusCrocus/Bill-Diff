export type CanonicalUom = "lb" | "gal" | "hr" | "seat_mo" | "kw" | "ea";

export type Vertical = "staples" | "freight" | "saas" | "utilities" | "labor";

export type DocumentType = "INVOICE" | "CREDIT_MEMO" | "QUOTE_RATE_SHEET";

export type LineType =
  | "PRODUCT"
  | "FEE"
  | "FUEL_SURCHARGE"
  | "TAX"
  | "DEDUCTION_OR_CREDIT";

export type AnomalyType =
  | "ARITHMETIC_ERROR"
  | "PRICE_CREEP"
  | "SHRINKFLATION"
  | "NEW_UNAPPROVED_FEE"
  | "FUZZY_DUPLICATE";

export interface RawInvoiceLine {
  line_number: number;
  page_number?: number;
  line_type: LineType;
  vendor_sku?: string;
  description: string;
  quantity: number;
  uom?: string;
  pack_size?: string;
  actual_weight?: number;
  actual_weight_uom?: string;
  billed_unit_price: number;
  billed_extended: number;
  price_basis?: "CASE" | "BASE_UNIT" | "AUTO";
  /** Optional base linehaul amount for freight fuel surcharges */
  base_freight_amount?: number;
}

export interface RawInvoiceDocument {
  invoice_id: string;
  invoice_number: string;
  vendor_name: string;
  vendor_ar_email?: string;
  vertical: Vertical;
  document_type: DocumentType;
  invoice_date: string; // YYYY-MM-DD
  service_date?: string; // YYYY-MM-DD
  due_date?: string; // YYYY-MM-DD
  currency?: string;
  total_stated: number;
  tax_amount?: number;
  /** Optional reference for CREDIT_MEMO documents */
  referenced_invoice_number?: string;
  /** Optional EIA diesel price override ($/gal) for freight invoices */
  eia_diesel_price?: number;
  source_filename?: string;
  lines: RawInvoiceLine[];
}

export interface ParsedPackSize {
  pack_count: number;
  pack_size: number;
  raw_uom: string;
  base_uom: CanonicalUom;
  /** Canonical base units per 1 case/unit, scaled by 1_000_000 (micro-units) */
  units_per_case_micro: bigint;
  is_compound: boolean;
  matched_text: string | null;
}

export interface NormalizedLine {
  line_number: number;
  page_number: number;
  line_type: LineType;
  vendor_canonical: string;
  vendor_sku: string | null;
  description: string;
  stripped_description_tokens: string;
  base_uom: CanonicalUom;
  sku_cluster_key: string | null;
  desc_cluster_key: string;
  cluster_id: string;
  case_qty_micro: bigint;
  pack_info: ParsedPackSize;
  is_catch_weight: boolean;
  actual_weight_micro: bigint | null;
  canonical_qty_micro: bigint;
  billed_unit_price_micro: bigint;
  billed_extended_cents: bigint;
  expected_extended_cents: bigint;
  horizontal_delta_cents: bigint;
  /** Effective price per canonical base unit (in micro-dollars = 10^-6 USD) */
  effective_unit_price_micro: bigint;
  /** Effective unit price derived from expected_extended_cents (excludes arithmetic error) */
  rate_effective_unit_price_micro: bigint;
  base_freight_cents: bigint | null;
}

export interface NormalizedInvoice {
  invoice_id: string;
  invoice_number: string;
  vendor_name: string;
  vendor_canonical: string;
  vendor_ar_email: string;
  vertical: Vertical;
  document_type: DocumentType;
  invoice_date: string;
  service_date: string;
  due_date?: string;
  total_stated_cents: bigint;
  tax_cents: bigint;
  referenced_invoice_number?: string;
  eia_diesel_price?: number;
  source_filename?: string;
  lines: NormalizedLine[];
}

export interface HorizontalGateFailure {
  invoice_number: string;
  line_number: number;
  page_number: number;
  description: string;
  billed_extended_cents: bigint;
  expected_extended_cents: bigint;
  delta_cents: bigint;
}

export interface ChecksumResult {
  invoice_number: string;
  horizontal_passed: boolean;
  vertical_passed: boolean;
  horizontal_failures: HorizontalGateFailure[];
  products_sum_cents: bigint;
  fees_sum_cents: bigint;
  tax_sum_cents: bigint;
  deductions_sum_cents: bigint;
  computed_total_cents: bigint;
  total_stated_cents: bigint;
  vertical_delta_cents: bigint;
}

export interface CreditMemoPairing {
  credit_memo_number: string;
  vendor_canonical: string;
  referenced_invoice_number: string;
  credit_amount_cents: bigint;
  applied_to_anomaly_id: string | null;
}

export interface DiffAnomaly {
  anomaly_id: string;
  anomaly_type: AnomalyType;
  vendor_name: string;
  vendor_canonical: string;
  vendor_ar_email: string;
  vertical: Vertical;
  invoice_number: string;
  invoice_date: string;
  line_number: number | null;
  page_number: number;
  description: string;
  baseline_invoice_number: string | null;
  baseline_date: string | null;
  base_uom: CanonicalUom | null;
  billed_effective_unit_price: number | null;
  anchor_effective_unit_price: number | null;
  canonical_qty: number | null;
  percent_variance: number | null;
  deadband_percent: number | null;
  overcharge_cents: bigint;
  overcharge_dollars: number;
  invoice_total_stated_cents: bigint;
  explanation: string;
  metadata?: Record<string, string | number | boolean | null>;
}

export interface SuppressedControl {
  invoice_number: string;
  vendor_name: string;
  line_number: number;
  page_number: number;
  description: string;
  reason: string;
  is_catch_weight: boolean;
  actual_weight: number | null;
  billed_effective_unit_price: number;
  anchor_effective_unit_price: number;
  percent_variance: number;
  deadband_percent: number;
  naive_case_unit_price: number | null;
  overcharge_cents: bigint;
}

export interface DiffReport {
  generated_at: string;
  invoices_analyzed: number;
  anomalies: DiffAnomaly[];
  suppressed_controls: SuppressedControl[];
  checksum_results: ChecksumResult[];
  credit_memo_pairings: CreditMemoPairing[];
  gross_overcharge_cents: bigint;
  credited_offset_cents: bigint;
  net_recoverable_cents: bigint;
  net_recoverable_dollars: number;
}

export interface DisputeEmailPayload {
  vendor_name: string;
  vendor_ar_email: string;
  invoice_number: string;
  subject: string;
  text_body: string;
  html_body: string;
  mailto_url: string;
  disputed_amount_cents: bigint;
  disputed_amount_dollars: number;
  undisputed_release_cents: bigint;
  undisputed_release_dollars: number;
  citations: string[];
}

export interface CompiledVendorParser {
  vendor_canonical: string;
  fingerprint: string;
  vertical: Vertical;
  version: number;
  compiled_at: string;
  line_pattern: string;
  header_tokens: string[];
  hit_count: number;
}

export interface ZdrParseRequest {
  raw_text: string;
  filename: string;
  store: false;
  zdr_strict: true;
  redacted_fields?: string[];
}

export interface ZdrParseResponse {
  document: RawInvoiceDocument;
  compiled_template?: CompiledVendorParser;
  zdr_verified: boolean;
  provider: string;
}
