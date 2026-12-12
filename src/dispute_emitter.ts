import { centsToDollars, formatCents } from "./normalizer.js";
import type { DiffAnomaly, DisputeEmailPayload } from "./types.js";

export interface DisputeEmitterOptions {
  buyerOrgName?: string;
  apContactName?: string;
  apReplyToEmail?: string;
}

/**
 * Generates ready-to-send `mailto:` and SMTP AR Credit-Memo Dispute Emails grouped by
 * (vendor, invoice_number), citing exact invoice #, line #, baseline invoice #, base-unit math,
 * undisputed balance release, and PDF page/line citations.
 */
export function emitDisputeEmails(
  anomalies: DiffAnomaly[],
  options: DisputeEmitterOptions = {}
): DisputeEmailPayload[] {
  const buyerOrg = options.buyerOrgName ?? "Accounts Payable";
  const apContact = options.apContactName ?? "AP Audit Team";
  const replyTo = options.apReplyToEmail ?? "ap@company.com";

  // Group anomalies by vendor + invoice_number
  const grouped = new Map<string, DiffAnomaly[]>();
  for (const anomaly of anomalies) {
    const key = `${anomaly.vendor_canonical}::${anomaly.invoice_number}`;
    const list = grouped.get(key) ?? [];
    list.push(anomaly);
    grouped.set(key, list);
  }

  const payloads: DisputeEmailPayload[] = [];

  for (const items of grouped.values()) {
    const first = items[0];
    const disputedCents = items.reduce((sum, a) => sum + a.overcharge_cents, 0n);
    const invoiceTotalCents = first.invoice_total_stated_cents;
    const isDuplicate = items.some((a) => a.anomaly_type === "FUZZY_DUPLICATE");
    const undisputedCents = isDuplicate
      ? 0n
      : invoiceTotalCents > disputedCents
        ? invoiceTotalCents - disputedCents
        : 0n;

    const citations: string[] = [];
    const textLines: string[] = [];
    const htmlRows: string[] = [];

    for (const a of items) {
      const loc =
        a.line_number !== null
          ? `PDF Page ${a.page_number}, Line ${a.line_number}`
          : `PDF Page ${a.page_number} (Document Level)`;
      const baselineRef = a.baseline_invoice_number
        ? `Baseline Invoice #${a.baseline_invoice_number} (${a.baseline_date ?? "prior"})`
        : "Invoice Arithmetic Checksum Gate";
      const mathDetail =
        a.billed_effective_unit_price !== null &&
        a.anchor_effective_unit_price !== null &&
        a.base_uom !== null
          ? `Billed $${a.billed_effective_unit_price.toFixed(2)}/${a.base_uom} vs. Baseline $${a.anchor_effective_unit_price.toFixed(2)}/${a.base_uom} across ${a.canonical_qty ?? 1} ${a.base_uom}`
          : a.explanation;

      const citation = `Invoice #${a.invoice_number} | ${loc} | ${a.anomaly_type} | ${baselineRef}`;
      citations.push(citation);

      textLines.push(
        `- [${a.anomaly_type}] ${a.description}\n` +
          `  Citation: ${loc} | Ref: ${baselineRef}\n` +
          `  Base-Unit Math: ${mathDetail}\n` +
          `  Credit Requested: ${formatCents(a.overcharge_cents)}`
      );

      htmlRows.push(
        `<tr>` +
          `<td style="padding:6px 10px;border:1px solid #d1d5db;">${escapeHtml(a.anomaly_type)}</td>` +
          `<td style="padding:6px 10px;border:1px solid #d1d5db;">${escapeHtml(loc)}</td>` +
          `<td style="padding:6px 10px;border:1px solid #d1d5db;">${escapeHtml(a.description)}<br/><small>${escapeHtml(mathDetail)}</small></td>` +
          `<td style="padding:6px 10px;border:1px solid #d1d5db;">${escapeHtml(baselineRef)}</td>` +
          `<td style="padding:6px 10px;border:1px solid #d1d5db;text-align:right;font-weight:600;">${escapeHtml(formatCents(a.overcharge_cents))}</td>` +
          `</tr>`
      );
    }

    const subject = isDuplicate
      ? `Duplicate Invoice Hold & Void Request — Invoice #${first.invoice_number} (${formatCents(disputedCents)})`
      : `Credit Memo Request (${formatCents(disputedCents)}) — Invoice #${first.invoice_number} | Undisputed Balance Released`;

    const releaseClause = isDuplicate
      ? `Because Invoice #${first.invoice_number} is a duplicate of Invoice #${first.baseline_invoice_number}, we have placed the full ${formatCents(disputedCents)} on hold and request a void/credit memo.`
      : `To keep our account current, we are releasing the undisputed balance of ${formatCents(undisputedCents)} (Invoice Total ${formatCents(invoiceTotalCents)} less ${formatCents(disputedCents)} disputed) on standard net terms and request a credit memo of ${formatCents(disputedCents)} for the variance(s) itemized below.`;

    const textBody = [
      `Hello ${first.vendor_name} Accounts Receivable,`,
      "",
      `During our line-item invoice audit for ${buyerOrg}, we identified ${items.length} billing variance(s) totaling ${formatCents(disputedCents)} on Invoice #${first.invoice_number} (dated ${first.invoice_date}).`,
      "",
      releaseClause,
      "",
      "Itemized Variances & Citations:",
      ...textLines,
      "",
      `Please reply to ${replyTo} with the updated credit memo referencing Invoice #${first.invoice_number} so we can close this item immediately.`,
      "",
      `Best regards,`,
      `${apContact}`,
      `${buyerOrg}`
    ].join("\n");

    const htmlBody = [
      `<div style="font-family:system-ui,-apple-system,sans-serif;color:#111827;line-height:1.5;">`,
      `<p>Hello ${escapeHtml(first.vendor_name)} Accounts Receivable,</p>`,
      `<p>During our line-item invoice audit for <strong>${escapeHtml(buyerOrg)}</strong>, we identified ${items.length} billing variance(s) totaling <strong>${escapeHtml(formatCents(disputedCents))}</strong> on <strong>Invoice #${escapeHtml(first.invoice_number)}</strong> (dated ${escapeHtml(first.invoice_date)}).</p>`,
      `<p>${escapeHtml(releaseClause)}</p>`,
      `<table style="border-collapse:collapse;width:100%;margin:12px 0;font-size:13px;">`,
      `<thead><tr style="background:#f3f4f6;">` +
        `<th style="padding:6px 10px;border:1px solid #d1d5db;text-align:left;">Type</th>` +
        `<th style="padding:6px 10px;border:1px solid #d1d5db;text-align:left;">PDF Citation</th>` +
        `<th style="padding:6px 10px;border:1px solid #d1d5db;text-align:left;">Item &amp; Base-Unit Math</th>` +
        `<th style="padding:6px 10px;border:1px solid #d1d5db;text-align:left;">Baseline Ref</th>` +
        `<th style="padding:6px 10px;border:1px solid #d1d5db;text-align:right;">Credit Due</th>` +
        `</tr></thead>`,
      `<tbody>${htmlRows.join("")}</tbody>`,
      `</table>`,
      `<p>Please reply to <a href="mailto:${escapeHtml(replyTo)}">${escapeHtml(replyTo)}</a> with the credit memo referencing Invoice #${escapeHtml(first.invoice_number)}.</p>`,
      `<p>Best regards,<br/>${escapeHtml(apContact)}<br/>${escapeHtml(buyerOrg)}</p>`,
      `</div>`
    ].join("");

    const mailtoUrl = `mailto:${encodeURIComponent(first.vendor_ar_email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(textBody)}`;

    payloads.push({
      vendor_name: first.vendor_name,
      vendor_ar_email: first.vendor_ar_email,
      invoice_number: first.invoice_number,
      subject,
      text_body: textBody,
      html_body: htmlBody,
      mailto_url: mailtoUrl,
      disputed_amount_cents: disputedCents,
      disputed_amount_dollars: centsToDollars(disputedCents),
      undisputed_release_cents: undisputedCents,
      undisputed_release_dollars: centsToDollars(undisputedCents),
      citations
    });
  }

  return payloads;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
