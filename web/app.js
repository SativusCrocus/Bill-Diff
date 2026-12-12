import sampleInvoices from "@fixtures/sample_90d_invoices.json";
import {
  CacheEd2Registry,
  emitDisputeEmails,
  formatCents,
  runDiffEngine
} from "@core/index";
import { extractPdfTextInBrowser } from "./pdf_worker";

const API_BASE = import.meta.env?.VITE_API_BASE ?? "http://localhost:8000";
const FREE_TIER_MAX_PDFS = 3;

const registry = new CacheEd2Registry();
let latestReport = null;
let activeCategory = "ALL";
let currentDisputes = new Map();
let activeDispute = null;

// DOM bindings
const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("file-input");
const browseBtn = document.getElementById("browse-files-btn");
const loadSampleBtn = document.getElementById("load-sample-btn");
const statusBar = document.getElementById("status-bar");
const freeTierNotice = document.getElementById("free-tier-notice");
const resultsSection = document.getElementById("results-section");

const kpiRecoverable = document.getElementById("kpi-recoverable");
const kpiRecoverableSub = document.getElementById("kpi-recoverable-sub");
const kpiCreep = document.getElementById("kpi-creep");
const kpiCreepCount = document.getElementById("kpi-creep-count");
const kpiShrink = document.getElementById("kpi-shrink");
const kpiShrinkCount = document.getElementById("kpi-shrink-count");
const kpiFeesMath = document.getElementById("kpi-fees-math");
const kpiLatency = document.getElementById("kpi-latency");
const suppressedBanner = document.getElementById("suppressed-banner");
const ledgerGroups = document.getElementById("ledger-groups");
const categoryFilters = document.getElementById("category-filters");

// Dispute Drawer elements
const disputeBackdrop = document.getElementById("dispute-backdrop");
const disputeDrawer = document.getElementById("dispute-drawer");
const drawerTitle = document.getElementById("drawer-title");
const drawerSummary = document.getElementById("drawer-summary");
const drawerEmailBody = document.getElementById("drawer-email-body");
const drawerMailtoLink = document.getElementById("drawer-mailto-link");
const drawerCopyBtn = document.getElementById("drawer-copy-btn");
const drawerSmtpBtn = document.getElementById("drawer-smtp-btn");
const drawerActionStatus = document.getElementById("drawer-action-status");

// Stripe Checkout Modal elements
const checkoutModal = document.getElementById("checkout-modal");
const checkoutModalTitle = document.getElementById("checkout-modal-title");
const checkoutPlanInput = document.getElementById("checkout-plan-input");
const checkoutSubmitBtn = document.getElementById("checkout-submit-btn");
const checkoutForm = document.getElementById("checkout-form");
const checkoutResult = document.getElementById("checkout-result");

const CATEGORY_META = {
  UNIT_PRICE_CREEP: {
    title: "Unit-Price Creep",
    subtitle: "Silent rate hikes above rolling 90d/365d anchor + vertical deadband"
  },
  SHRINKFLATION: {
    title: "Pack-Size Shrinkflation",
    subtitle: "Hidden pack reduction (e.g., 6/5 LB → 4/5 LB) at unchanged case price"
  },
  STEALTH_FEES: {
    title: "Stealth Unapproved Fees",
    subtitle: "Net-new accessorials (N ≥ 2 prior invoices = 0) & fuel surcharges over EIA diesel"
  },
  MATH_AND_DUPES: {
    title: "Math & Near-Duplicate Errors",
    subtitle: "Horizontal/vertical checksum failures & fuzzy duplicate re-bills (±$0.01, ±7d)"
  }
};

function classifyAnomaly(anomaly) {
  if (anomaly.anomaly_type === "SHRINKFLATION") return "SHRINKFLATION";
  if (
    anomaly.anomaly_type === "NEW_UNAPPROVED_FEE" ||
    anomaly.metadata?.eia_series_id
  ) {
    return "STEALTH_FEES";
  }
  if (
    anomaly.anomaly_type === "ARITHMETIC_ERROR" ||
    anomaly.anomaly_type === "FUZZY_DUPLICATE"
  ) {
    return "MATH_AND_DUPES";
  }
  return "UNIT_PRICE_CREEP";
}

function setStatus(message) {
  statusBar.textContent = message;
  statusBar.classList.remove("hidden");
}

function parseCsvInvoices(csvText, filename) {
  const rows = csvText
    .split(/\r?\n/)
    .map((r) => r.trim())
    .filter(Boolean);
  if (rows.length < 2) return [];

  const headers = rows[0].split(",").map((h) => h.trim().toLowerCase());
  const idx = (name) => headers.indexOf(name);
  const byInvoice = new Map();

  for (let i = 1; i < rows.length; i++) {
    const cols = rows[i].split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
    const invoiceNumber = cols[idx("invoice_number")] || `CSV-${i}`;
    const vendorName = cols[idx("vendor_name")] || "CSV Vendor";
    const invoiceDate =
      cols[idx("invoice_date")] || new Date().toISOString().slice(0, 10);
    const vertical = cols[idx("vertical")] || "staples";

    if (!byInvoice.has(invoiceNumber)) {
      byInvoice.set(invoiceNumber, {
        invoice_id: `csv-${invoiceNumber}`,
        invoice_number: invoiceNumber,
        vendor_name: vendorName,
        vertical,
        document_type: "INVOICE",
        invoice_date: invoiceDate,
        service_date: invoiceDate,
        total_stated: 0,
        source_filename: filename,
        lines: []
      });
    }

    const doc = byInvoice.get(invoiceNumber);
    const qty = Number.parseFloat(cols[idx("quantity")] || "1") || 1;
    const unitPrice = Number.parseFloat(cols[idx("billed_unit_price")] || "0") || 0;
    const ext = Number.parseFloat(cols[idx("billed_extended")] || String(qty * unitPrice)) || 0;

    doc.lines.push({
      line_number: doc.lines.length + 1,
      page_number: 1,
      line_type: (cols[idx("line_type")] || "PRODUCT").toUpperCase(),
      vendor_sku: cols[idx("vendor_sku")] || undefined,
      description: cols[idx("description")] || "Line Item",
      quantity: qty,
      uom: cols[idx("uom")] || "EA",
      pack_size: cols[idx("pack_size")] || undefined,
      actual_weight: cols[idx("actual_weight")]
        ? Number.parseFloat(cols[idx("actual_weight")])
        : undefined,
      billed_unit_price: unitPrice,
      billed_extended: ext
    });
    doc.total_stated = Number((doc.total_stated + ext).toFixed(2));
  }

  return Array.from(byInvoice.values());
}

function renderReport(report, latencyMs) {
  latestReport = report;
  resultsSection.classList.remove("hidden");

  const buckets = {
    UNIT_PRICE_CREEP: [],
    SHRINKFLATION: [],
    STEALTH_FEES: [],
    MATH_AND_DUPES: []
  };

  for (const anomaly of report.anomalies) {
    buckets[classifyAnomaly(anomaly)].push(anomaly);
  }

  const sumCents = (arr) => arr.reduce((acc, item) => acc + item.overcharge_cents, 0n);
  const creepCents = sumCents(buckets.UNIT_PRICE_CREEP);
  const shrinkCents = sumCents(buckets.SHRINKFLATION);
  const feesAndMathCents =
    sumCents(buckets.STEALTH_FEES) + sumCents(buckets.MATH_AND_DUPES);

  kpiRecoverable.textContent = formatCents(report.net_recoverable_cents);
  kpiRecoverableSub.textContent = `${report.invoices_analyzed} invoices audited · 100% in-browser`;
  kpiCreep.textContent = formatCents(creepCents);
  kpiCreepCount.textContent = `${buckets.UNIT_PRICE_CREEP.length} line(s) flagged`;
  kpiShrink.textContent = formatCents(shrinkCents);
  kpiShrinkCount.textContent = `${buckets.SHRINKFLATION.length} pack-size trap(s)`;
  kpiFeesMath.textContent = formatCents(feesAndMathCents);
  kpiLatency.textContent = `${latencyMs.toFixed(1)} ms local browser math`;

  // Precompute dispute emails for instant 1-click drawer opening
  const emails = emitDisputeEmails(report.anomalies, {
    buyerOrgName: "Your Organization",
    apContactName: "AP Audit Team",
    apReplyToEmail: "ap@company.com"
  });
  currentDisputes = new Map(
    emails.map((e) => [`${e.vendor_name}::${e.invoice_number}`, e])
  );

  renderSuppressedControls(report.suppressed_controls);
  renderLedgerGroups(buckets);
}

function renderSuppressedControls(controls) {
  if (!controls || controls.length === 0) {
    suppressedBanner.classList.add("hidden");
    return;
  }

  suppressedBanner.classList.remove("hidden");
  suppressedBanner.innerHTML = controls
    .map(
      (c) => `
      <div class="suppressed-item">
        <div class="suppressed-badge-row">
          <span class="suppressed-pill">✓ SUPPRESSED FALSE POSITIVE · $0.00 VARIANCE</span>
          <strong>${escapeHtml(c.vendor_name)} · #${escapeHtml(c.invoice_number)} · ${escapeHtml(c.description)}</strong>
        </div>
        <div class="suppressed-detail">
          ${escapeHtml(c.reason)}
          ${
            c.naive_case_unit_price !== null
              ? ` Naive case-weight math would have falsely flagged $${c.naive_case_unit_price.toFixed(2)}/lb — cleanly suppressed by catch-weight verification.`
              : ""
          }
        </div>
      </div>
    `
    )
    .join("");
}

function renderLedgerGroups(buckets) {
  ledgerGroups.innerHTML = "";
  const categories =
    activeCategory === "ALL"
      ? ["UNIT_PRICE_CREEP", "SHRINKFLATION", "STEALTH_FEES", "MATH_AND_DUPES"]
      : [activeCategory];

  for (const catKey of categories) {
    const items = buckets[catKey];
    if (!items || items.length === 0) continue;

    const meta = CATEGORY_META[catKey];
    const subtotalCents = items.reduce((sum, a) => sum + a.overcharge_cents, 0n);

    const panel = document.createElement("div");
    panel.className = "panel";
    panel.innerHTML = `
      <div class="panel-header">
        <div>
          <h3>${escapeHtml(meta.title)}</h3>
          <span class="panel-note">${escapeHtml(meta.subtitle)}</span>
        </div>
        <span class="panel-subtotal">+${escapeHtml(formatCents(subtotalCents))}</span>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Flag</th>
              <th>Vendor &amp; Invoice</th>
              <th>Line Item &amp; Base-Unit Math</th>
              <th>Citation</th>
              <th class="num">Overcharge</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map((a) => {
                const loc =
                  a.line_number !== null
                    ? `Page ${a.page_number}, Line ${a.line_number}`
                    : `Page ${a.page_number} (Doc)`;
                const baseline = a.baseline_invoice_number
                  ? `vs #${a.baseline_invoice_number}`
                  : "Checksum Gate";
                const disputeKey = `${a.vendor_name}::${a.invoice_number}`;
                return `
                  <tr>
                    <td><span class="tag tag-${a.anomaly_type}">${escapeHtml(a.anomaly_type)}</span></td>
                    <td>
                      <strong>${escapeHtml(a.vendor_name)}</strong>
                      <span class="sub-line">#${escapeHtml(a.invoice_number)} · ${escapeHtml(a.invoice_date)}</span>
                    </td>
                    <td>
                      <strong>${escapeHtml(a.description)}</strong>
                      <span class="sub-line">${escapeHtml(a.explanation)}</span>
                    </td>
                    <td>
                      <span>${escapeHtml(loc)}</span>
                      <span class="sub-line">${escapeHtml(baseline)}</span>
                    </td>
                    <td class="num"><span class="overcharge-val">+${escapeHtml(formatCents(a.overcharge_cents))}</span></td>
                    <td>
                      <button class="btn btn-secondary btn-sm draft-credit-btn" type="button" data-key="${escapeHtml(disputeKey)}">
                        Draft Vendor Credit Email
                      </button>
                    </td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    `;
    ledgerGroups.appendChild(panel);
  }

  ledgerGroups.querySelectorAll(".draft-credit-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.key ?? "";
      const payload = currentDisputes.get(key);
      if (payload) openDisputeDrawer(payload);
    });
  });
}

function openDisputeDrawer(payload) {
  activeDispute = payload;
  drawerTitle.textContent = `${payload.vendor_name} · Invoice #${payload.invoice_number}`;
  drawerSummary.innerHTML = `
    <div class="drawer-stat"><span>To (Vendor AR)</span><strong>${escapeHtml(payload.vendor_ar_email)}</strong></div>
    <div class="drawer-stat"><span>Credit Requested</span><strong class="text-danger">${escapeHtml(formatCents(payload.disputed_amount_cents))}</strong></div>
    <div class="drawer-stat"><span>Undisputed Balance Released</span><strong class="text-accent">${escapeHtml(formatCents(payload.undisputed_release_cents))}</strong></div>
  `;
  drawerEmailBody.textContent = payload.text_body;
  drawerMailtoLink.href = payload.mailto_url;
  drawerActionStatus.textContent = "";
  disputeBackdrop.classList.remove("hidden");
  disputeDrawer.classList.remove("hidden");
}

function closeDisputeDrawer() {
  disputeBackdrop.classList.add("hidden");
  disputeDrawer.classList.add("hidden");
}

async function handleDroppedFiles(fileList) {
  const allFiles = Array.from(fileList);
  if (allFiles.length === 0) return;

  const pdfFiles = allFiles.filter((f) => f.name.toLowerCase().endsWith(".pdf"));
  let filesToProcess = allFiles;

  if (pdfFiles.length > FREE_TIER_MAX_PDFS) {
    freeTierNotice.innerHTML = `
      Free local tier processes up to <strong>3 PDFs per manual drop</strong>. Showing the first 3 PDFs locally —
      <a href="#pricing-section">upgrade to Pro ($79/mo) or Bookkeeper Multi-Client ($249/mo)</a> for unlimited bulk drops and <code>audit-[org]@bill-diff.io</code> auto-forwarding.
    `;
    freeTierNotice.classList.remove("hidden");
    let keptPdfs = 0;
    filesToProcess = allFiles.filter((f) => {
      if (!f.name.toLowerCase().endsWith(".pdf")) return true;
      keptPdfs += 1;
      return keptPdfs <= FREE_TIER_MAX_PDFS;
    });
  } else {
    freeTierNotice.classList.add("hidden");
  }

  const t0 = performance.now();
  setStatus(
    `Extracting ${filesToProcess.length} file(s) locally in pdfjs-dist Web Worker (zero network upload)...`
  );

  const docs = [];
  for (const file of filesToProcess) {
    const lower = file.name.toLowerCase();
    if (lower.endsWith(".json")) {
      const parsed = JSON.parse(await file.text());
      if (Array.isArray(parsed)) docs.push(...parsed);
      else docs.push(parsed);
    } else if (lower.endsWith(".csv")) {
      docs.push(...parseCsvInvoices(await file.text(), file.name));
    } else if (lower.endsWith(".pdf")) {
      const extracted = await extractPdfTextInBrowser(file);
      const parsed = await registry.parseWithFallback(
        extracted.fullText,
        file.name
      );
      docs.push(parsed.document);
    }
  }

  const report = runDiffEngine(docs);
  const elapsed = performance.now() - t0;
  setStatus(
    `100% Local Audit Complete (${elapsed.toFixed(1)} ms) — ${docs.length} document(s) scanned, ${formatCents(report.net_recoverable_cents)} recoverable.`
  );
  renderReport(report, elapsed);
}

// Event listeners
loadSampleBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  freeTierNotice.classList.add("hidden");
  const t0 = performance.now();
  const report = runDiffEngine(sampleInvoices);
  const elapsed = performance.now() - t0;
  setStatus(
    `Loaded 90-Day Multi-Vertical Sample (${sampleInvoices.length} invoices across 6 vendors) in ${elapsed.toFixed(1)} ms — 100% local browser execution.`
  );
  renderReport(report, elapsed);
  resultsSection.scrollIntoView({ behavior: "smooth", block: "start" });
});

browseBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  fileInput.click();
});

dropzone.addEventListener("click", () => fileInput.click());
dropzone.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropzone.classList.add("dragover");
});
dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
dropzone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropzone.classList.remove("dragover");
  if (e.dataTransfer?.files) void handleDroppedFiles(e.dataTransfer.files);
});
fileInput.addEventListener("change", () => {
  if (fileInput.files) void handleDroppedFiles(fileInput.files);
});

categoryFilters.querySelectorAll(".pill").forEach((pill) => {
  pill.addEventListener("click", () => {
    categoryFilters.querySelectorAll(".pill").forEach((p) => p.classList.remove("active"));
    pill.classList.add("active");
    activeCategory = pill.dataset.cat ?? "ALL";
    if (latestReport) {
      const buckets = {
        UNIT_PRICE_CREEP: [],
        SHRINKFLATION: [],
        STEALTH_FEES: [],
        MATH_AND_DUPES: []
      };
      for (const a of latestReport.anomalies) buckets[classifyAnomaly(a)].push(a);
      renderLedgerGroups(buckets);
    }
  });
});

document.getElementById("close-drawer-btn").addEventListener("click", closeDisputeDrawer);
disputeBackdrop.addEventListener("click", closeDisputeDrawer);

drawerCopyBtn.addEventListener("click", async () => {
  if (!activeDispute) return;
  try {
    await navigator.clipboard.writeText(
      `Subject: ${activeDispute.subject}\n\n${activeDispute.text_body}`
    );
    drawerActionStatus.textContent = "Copied subject & dispute email to clipboard.";
  } catch {
    drawerActionStatus.textContent = "Clipboard blocked — select text above or use mailto:.";
  }
});

drawerSmtpBtn.addEventListener("click", async () => {
  if (!activeDispute) return;
  drawerActionStatus.textContent = "Dispatching AR credit-memo email via SMTP...";
  try {
    const res = await fetch(`${API_BASE}/api/v1/disputes/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        to: activeDispute.vendor_ar_email,
        invoice_number: activeDispute.invoice_number,
        subject: activeDispute.subject,
        text_body: activeDispute.text_body,
        html_body: activeDispute.html_body,
        disputed_amount_cents: Number(activeDispute.disputed_amount_cents),
        undisputed_release_cents: Number(activeDispute.undisputed_release_cents)
      })
    });
    const data = await res.json();
    drawerActionStatus.textContent = `Sent (${data.delivery_mode}) · Dispatch ID ${data.dispatch_id}`;
  } catch {
    drawerActionStatus.textContent =
      "SMTP backend offline — click 'Open in Mail Client (mailto:)' or 'Copy Email Text' to send immediately.";
  }
});

document.getElementById("pricing-free-btn").addEventListener("click", () => {
  window.scrollTo({ top: 0, behavior: "smooth" });
});

document.querySelectorAll(".checkout-trigger").forEach((btn) => {
  btn.addEventListener("click", () => {
    const plan = btn.dataset.plan ?? "pro_79";
    const price = btn.dataset.price ?? "79";
    const title = btn.dataset.title ?? "Pro Continuous Monitor ($79/mo)";
    checkoutPlanInput.value = plan;
    checkoutModalTitle.textContent = title;
    checkoutSubmitBtn.textContent = `Continue to Stripe Checkout ($${price}/mo)`;
    checkoutResult.classList.add("hidden");
    checkoutModal.classList.remove("hidden");
  });
});

document.getElementById("close-checkout-modal").addEventListener("click", () => {
  checkoutModal.classList.add("hidden");
});

checkoutForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const orgSlug = document.getElementById("org-slug-input").value.trim().toLowerCase();
  const customerEmail = document.getElementById("customer-email-input").value.trim();
  const planTier = checkoutPlanInput.value;

  try {
    const res = await fetch(`${API_BASE}/api/v1/stripe/checkout-session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        org_slug: orgSlug,
        customer_email: customerEmail,
        plan_tier: planTier
      })
    });
    const data = await res.json();
    checkoutResult.innerHTML = `
      <strong>Inbox Reserved:</strong> <code>${escapeHtml(data.forwarding_address)}</code><br/>
      <strong>Plan:</strong> ${escapeHtml(data.plan)} ($${escapeHtml(String(data.price_monthly_usd))}/mo)<br/>
      Stripe Checkout Session: <a href="${escapeHtml(data.checkout_url)}" target="_blank" rel="noopener">${escapeHtml(data.session_id)}</a>
    `;
  } catch {
    const priceLabel = planTier === "bookkeeper_249" ? "$249/mo Bookkeeper Multi-Client" : "$79/mo Pro Continuous Monitor";
    checkoutResult.innerHTML = `
      <strong>Local Preview:</strong> Forwarding inbox <code>audit-${escapeHtml(orgSlug)}@bill-diff.io</code> reserved for ${escapeHtml(priceLabel)}. Run the FastAPI backend to open live Stripe Checkout.
    `;
  }
  checkoutResult.classList.remove("hidden");
});

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
