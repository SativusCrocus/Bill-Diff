import { canonicalizeVendor } from "./normalizer.js";
import type {
  CompiledVendorParser,
  RawInvoiceDocument,
  RawInvoiceLine,
  Vertical,
  ZdrParseRequest,
  ZdrParseResponse
} from "./types.js";

/**
 * Deterministic layout fingerprint derived from header tokens and column layout.
 */
export function computeLayoutFingerprint(rawText: string): string {
  const headerLines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim().toLowerCase())
    .filter((l) => l.length > 0)
    .slice(0, 12);

  const signature = headerLines
    .map((line) => line.replace(/[0-9$.,#/-]+/g, "").replace(/\s+/g, " ").trim())
    .filter((line) => line.length >= 3)
    .slice(0, 6)
    .join("|");

  // Deterministic FNV-1a 32-bit hash (zero external crypto dependency, browser + Node safe)
  let hash = 0x811c9dc5;
  for (let i = 0; i < signature.length; i++) {
    hash ^= signature.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `ed2_${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

/**
 * Redacts account numbers, routing numbers, and SSN/EIN patterns before ZDR fallback calls.
 */
export function redactSensitiveInvoiceText(rawText: string): {
  redactedText: string;
  redactedFields: string[];
} {
  const redactedFields: string[] = [];
  let text = rawText;

  const acctRegex = /\b(acct|account|routing|aba|iban)[\s#:.-]*([0-9-]{6,18})\b/gi;
  if (acctRegex.test(text)) {
    redactedFields.push("BANK_OR_ACCOUNT_NUMBER");
    text = text.replace(acctRegex, "$1 [REDACTED]");
  }

  const taxIdRegex = /\b\d{2}-\d{7}\b|\b\d{3}-\d{2}-\d{4}\b/g;
  if (taxIdRegex.test(text)) {
    redactedFields.push("TAX_ID");
    text = text.replace(taxIdRegex, "[REDACTED_TAX_ID]");
  }

  return { redactedText: text, redactedFields };
}

export type ZdrTransport = (
  request: ZdrParseRequest
) => Promise<ZdrParseResponse>;

/**
 * CACHE-ED2 compiled per-vendor deterministic parser registry paired with a
 * ZDR-strict (`store=false`) fallback interface for unseen layouts or scanned pages.
 */
export class CacheEd2Registry {
  private byFingerprint = new Map<string, CompiledVendorParser>();
  private byVendor = new Map<string, CompiledVendorParser>();

  constructor(seedTemplates: CompiledVendorParser[] = DEFAULT_COMPILED_TEMPLATES) {
    for (const tpl of seedTemplates) {
      this.register(tpl);
    }
  }

  register(template: CompiledVendorParser): void {
    this.byFingerprint.set(template.fingerprint, template);
    this.byVendor.set(template.vendor_canonical, template);
  }

  lookup(rawText: string, vendorHint?: string): CompiledVendorParser | null {
    const fp = computeLayoutFingerprint(rawText);
    const byFp = this.byFingerprint.get(fp);
    if (byFp) {
      byFp.hit_count += 1;
      return byFp;
    }

    const lower = rawText.toLowerCase();
    for (const tpl of this.byVendor.values()) {
      if (tpl.header_tokens.every((token) => lower.includes(token.toLowerCase()))) {
        tpl.hit_count += 1;
        return tpl;
      }
    }

    if (vendorHint) {
      const canonical = canonicalizeVendor(vendorHint);
      const byV = this.byVendor.get(canonical);
      if (byV) {
        byV.hit_count += 1;
        return byV;
      }
    }

    return null;
  }

  listTemplates(): CompiledVendorParser[] {
    return Array.from(this.byVendor.values());
  }

  /**
   * Parses raw PDF text deterministically on CACHE-ED2 hit; otherwise invokes ZDR-strict
   * (`store: false`) fallback transport and compiles the discovered layout back into CACHE-ED2.
   */
  async parseWithFallback(
    rawText: string,
    filename: string,
    zdrTransport?: ZdrTransport
  ): Promise<{
    document: RawInvoiceDocument;
    cache_hit: boolean;
    zdr_used: boolean;
    fingerprint: string;
  }> {
    const fingerprint = computeLayoutFingerprint(rawText);
    const template = this.lookup(rawText);

    if (template) {
      const doc = parseTextWithCompiledTemplate(rawText, filename, template);
      if (doc.lines.length > 0) {
        return {
          document: doc,
          cache_hit: true,
          zdr_used: false,
          fingerprint
        };
      }
    }

    // Cache miss or scanned layout -> enforce ZDR-strict store=false contract
    const { redactedText, redactedFields } = redactSensitiveInvoiceText(rawText);
    const zdrRequest: ZdrParseRequest = {
      raw_text: redactedText,
      filename,
      store: false,
      zdr_strict: true,
      redacted_fields: redactedFields
    };

    if (zdrTransport) {
      const response = await zdrTransport(zdrRequest);
      if (!response.zdr_verified) {
        throw new Error("ZDR policy violation: fallback provider did not verify store=false");
      }
      if (response.compiled_template) {
        this.register(response.compiled_template);
      } else {
        this.register({
          vendor_canonical: canonicalizeVendor(response.document.vendor_name),
          fingerprint,
          vertical: response.document.vertical,
          version: 1,
          compiled_at: new Date().toISOString(),
          line_pattern: GENERIC_LINE_REGEX.source,
          header_tokens: [response.document.vendor_name.toLowerCase()],
          hit_count: 1
        });
      }
      return {
        document: response.document,
        cache_hit: false,
        zdr_used: true,
        fingerprint
      };
    }

    // Local deterministic generic tabular parser when no remote ZDR backend is configured
    const fallbackDoc = parseGenericTabularInvoice(rawText, filename);
    this.register({
      vendor_canonical: canonicalizeVendor(fallbackDoc.vendor_name),
      fingerprint,
      vertical: fallbackDoc.vertical,
      version: 1,
      compiled_at: new Date().toISOString(),
      line_pattern: GENERIC_LINE_REGEX.source,
      header_tokens: [fallbackDoc.vendor_name.toLowerCase()],
      hit_count: 1
    });

    return {
      document: fallbackDoc,
      cache_hit: false,
      zdr_used: false,
      fingerprint
    };
  }
}

const GENERIC_LINE_REGEX =
  /^(?:(?<sku>[A-Z0-9-]{3,16})\s+)?(?<desc>.+?)\s+(?<qty>\d+(?:\.\d+)?)\s+(?<uom>CS|CASE|EA|LB|#|OZ|GAL|QT|HR|KW|KWH|SEAT|MO)?\s*\$?(?<unit>\d[\d,]*\.\d{2,4})\s+\$?(?<ext>\d[\d,]*\.\d{2})$/i;

function parseTextWithCompiledTemplate(
  rawText: string,
  filename: string,
  template: CompiledVendorParser
): RawInvoiceDocument {
  const regex = new RegExp(template.line_pattern, "i");
  return extractDocumentWithRegex(rawText, filename, regex, template.vertical);
}

export function parseGenericTabularInvoice(
  rawText: string,
  filename: string
): RawInvoiceDocument {
  return extractDocumentWithRegex(rawText, filename, GENERIC_LINE_REGEX, inferVertical(rawText));
}

function extractDocumentWithRegex(
  rawText: string,
  filename: string,
  lineRegex: RegExp,
  vertical: Vertical
): RawInvoiceDocument {
  const linesText = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const vendorMatch = rawText.match(/(?:vendor|from|remit to)\s*[:\-]\s*(.+)/i);
  const vendorName = vendorMatch ? vendorMatch[1].trim() : linesText[0] ?? "Unknown Vendor";
  const invNumMatch = rawText.match(/invoice\s*(?:#|no\.?|number)\s*[:\-]?\s*([A-Z0-9-]+)/i);
  const invoiceNumber = invNumMatch ? invNumMatch[1].trim() : filename.replace(/\.pdf$/i, "");
  const dateMatch = rawText.match(/(?:invoice\s*date|date)\s*[:\-]?\s*(\d{4}-\d{2}-\d{2})/i);
  const invoiceDate = dateMatch ? dateMatch[1] : new Date().toISOString().slice(0, 10);
  const totalMatch = rawText.match(/(?:total\s*due|invoice\s*total|total)\s*[:\-]?\s*\$?(\d[\d,]*\.\d{2})/i);

  const parsedLines: RawInvoiceLine[] = [];
  let lineNum = 1;

  for (const row of linesText) {
    const m = lineRegex.exec(row);
    if (!m || !m.groups) continue;
    const desc = m.groups.desc.trim();
    const qty = Number.parseFloat(m.groups.qty);
    const unit = Number.parseFloat(m.groups.unit.replace(/,/g, ""));
    const ext = Number.parseFloat(m.groups.ext.replace(/,/g, ""));
    const isFuel = /fuel\s*surcharge/i.test(desc);
    const isFee = /liftgate|fee|surcharge|delivery|handling/i.test(desc);
    parsedLines.push({
      line_number: lineNum++,
      page_number: 1,
      line_type: isFuel ? "FUEL_SURCHARGE" : isFee ? "FEE" : "PRODUCT",
      vendor_sku: m.groups.sku || undefined,
      description: desc,
      quantity: qty,
      uom: m.groups.uom || "EA",
      billed_unit_price: unit,
      billed_extended: ext
    });
  }

  const computedSum = parsedLines.reduce((s, l) => s + l.billed_extended, 0);
  const totalStated = totalMatch
    ? Number.parseFloat(totalMatch[1].replace(/,/g, ""))
    : Number(computedSum.toFixed(2));

  return {
    invoice_id: `${canonicalizeVendor(vendorName)}-${invoiceNumber}`,
    invoice_number: invoiceNumber,
    vendor_name: vendorName,
    vertical,
    document_type: /credit\s*memo/i.test(rawText) ? "CREDIT_MEMO" : "INVOICE",
    invoice_date: invoiceDate,
    service_date: invoiceDate,
    total_stated: totalStated,
    source_filename: filename,
    lines: parsedLines
  };
}

function inferVertical(rawText: string): Vertical {
  const lower = rawText.toLowerCase();
  if (/sysco|us foods|mozzarella|chicken|brisket|produce/.test(lower)) return "staples";
  if (/ltl|freight|linehaul|liftgate|fuel surcharge/.test(lower)) return "freight";
  if (/seat|saas|license|subscription|cloud/.test(lower)) return "saas";
  if (/kw|kwh|electric|demand charge|utility/.test(lower)) return "utilities";
  return "labor";
}

export const DEFAULT_COMPILED_TEMPLATES: CompiledVendorParser[] = [
  {
    vendor_canonical: "sysco",
    fingerprint: "ed2_sysco_v1",
    vertical: "staples",
    version: 1,
    compiled_at: "2026-01-01T00:00:00Z",
    line_pattern: GENERIC_LINE_REGEX.source,
    header_tokens: ["sysco"],
    hit_count: 0
  },
  {
    vendor_canonical: "us",
    fingerprint: "ed2_usfoods_v1",
    vertical: "staples",
    version: 1,
    compiled_at: "2026-01-01T00:00:00Z",
    line_pattern: GENERIC_LINE_REGEX.source,
    header_tokens: ["us foods"],
    hit_count: 0
  },
  {
    vendor_canonical: "regional_ltl_freight",
    fingerprint: "ed2_regionalltl_v1",
    vertical: "freight",
    version: 1,
    compiled_at: "2026-01-01T00:00:00Z",
    line_pattern: GENERIC_LINE_REGEX.source,
    header_tokens: ["regional ltl"],
    hit_count: 0
  },
  {
    vendor_canonical: "cloudcrm",
    fingerprint: "ed2_cloudcrm_v1",
    vertical: "saas",
    version: 1,
    compiled_at: "2026-01-01T00:00:00Z",
    line_pattern: GENERIC_LINE_REGEX.source,
    header_tokens: ["cloudcrm"],
    hit_count: 0
  },
  {
    vendor_canonical: "metro_electric",
    fingerprint: "ed2_metroelectric_v1",
    vertical: "utilities",
    version: 1,
    compiled_at: "2026-01-01T00:00:00Z",
    line_pattern: GENERIC_LINE_REGEX.source,
    header_tokens: ["metro electric"],
    hit_count: 0
  },
  {
    vendor_canonical: "apex_mechanical",
    fingerprint: "ed2_apexmechanical_v1",
    vertical: "labor",
    version: 1,
    compiled_at: "2026-01-01T00:00:00Z",
    line_pattern: GENERIC_LINE_REGEX.source,
    header_tokens: ["apex mechanical"],
    hit_count: 0
  }
];
