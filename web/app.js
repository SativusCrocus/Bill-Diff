import sample from "@fixtures/sample_90d_invoices.json";
import {
  runDiffEngine,
  formatCents as money,
  emitDisputeEmails,
} from "@core/index";
import Papa from "papaparse";
import { readFiles } from "./imports";
const $ = (id) => document.getElementById(id);
const escape = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const paths = {
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  file: "M5 3h10l4 4v14H5zM14 3v5h5M9 12h6M9 16h5",
  shield: "M12 2l9 4v6q-1 7-9 10-8-3-9-10V6zM8 12l3 3 5-6",
  help: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9a3 3 0 1 1 4 3q-1 0-1 2M12 17v.1",
  info: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v6M12 7v.1",
  download: "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
  plus: "M12 4v16M4 12h16",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
  filter: "M3 7h5m4 0h9M3 17h10m4 0h4M8 5h4v4H8zM13 15h4v4h-4z",
  close: "M5 5l14 14M19 5 5 19",
  arrow: "M9 6l6 6-6 6",
  upload: "M12 16V4M6 10l6-6 6 6M3 16v5h18v-5",
  calendar: "M3 5h18v16H3zM3 10h18M7 3v4M17 3v4",
};
const icon = (k) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[k]}"/></svg>`;
document
  .querySelectorAll("[data-icon]")
  .forEach((i) => (i.innerHTML = icon(i.dataset.icon)));
$("waves").innerHTML = Array.from(
  { length: 46 },
  (_, i) =>
    `<path d="M ${110 + i * 3} 285 C 290 ${210 - i * 5}, 390 ${370 - i * 7}, 545 ${-36 + i * 5}" fill="none" stroke="#c5fc78" stroke-width=".95" opacity="${0.22 + i * 0.009}"/>`,
).join("");
const names = [
  "Price increase",
  "Possible duplicate",
  "Fees & surcharges",
  "Pack reduction",
  "Math error",
];
const types = [
  "PRICE_CREEP",
  "FUZZY_DUPLICATE",
  "NEW_UNAPPROVED_FEE",
  "SHRINKFLATION",
  "ARITHMETIC_ERROR",
];
const group = (a) =>
  a.metadata?.eia_series_id ? 2 : types.indexOf(a.anomaly_type);
const label = (a) =>
  a.metadata?.eia_series_id ? "Fuel surcharge" : names[group(a)];

names.forEach((name, i) => $("category").add(new Option(name, i)));
let docs,
  report,
  demo,
  view,
  visible,
  descending = true;
function audit(input, isSample) {
  const result = runDiffEngine(input);
  report = result;
  docs = input;
  demo = isSample;
  const dates = docs.map((d) => d.invoice_date).sort();
  const date = (d) =>
    new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    });
  $("source").innerHTML =
    `<span>${demo ? "Sample data" : "Local audit"}</span> ${icon("calendar")} ${date(dates[0])} – ${date(dates.at(-1))}`;
  const [major, minor] = money(report.net_recoverable_cents).split(".");
  $("amount").innerHTML = major + "<span>." + minor + "</span>";
  $("amount").style.fontSize = major.length > 8 ? "clamp(25px, 6vw, 38px)" : "";
  $("offset").textContent =
    money(report.credited_offset_cents) + " in matched credits";
  $("stats").innerHTML = [
    [report.invoices_analyzed, "Invoices"],
    [new Set(docs.map((d) => d.vendor_name)).size, "Vendors"],
    [report.anomalies.length, "Findings"],
  ]
    .map(([n, s]) => `<div><strong>${n}</strong>${s}</div>`)
    .join("");
  const totals = names.map((name, i) =>
    report.anomalies
      .filter((a) => group(a) === i)
      .reduce((s, a) => s + a.overcharge_cents, 0n),
  );
  const pct = (n) =>
    report.gross_overcharge_cents
      ? (Number(n) * 100) / Number(report.gross_overcharge_cents)
      : 0;
  $("track").innerHTML = totals
    .map((n, i) =>
      n > 0n ? `<span class="c${i}" style="width:${pct(n)}%"></span>` : "",
    )
    .join("");
  $("legend").innerHTML = totals
    .map(
      (n, i) =>
        `<button class="c${i}" data-group="${i}"><b></b>${names[i]}<small>${pct(n).toFixed(1)}%</small><strong>${money(n)}</strong></button>`,
    )
    .join("");
  switchView("overview");
}
function switchView(key) {
  view = key;
  document
    .querySelectorAll("nav button")
    .forEach((b) => b.setAttribute("aria-pressed", b.id === key));
  $("query").value = "";
  $("category").value = "";
  $("category").parentElement.hidden = view !== "overview";
  $("query").placeholder =
    "Search " +
    { overview: "findings", invoices: "invoices", controls: "controls" }[key];
  render();
}
const value = (a) =>
  a.overcharge_cents ?? BigInt(Math.round(a.total_stated * 100));
function render() {
  const finding = view === "overview",
    invoice = view === "invoices";
  const list = finding
    ? report.anomalies
    : invoice
      ? docs
      : report.suppressed_controls;
  const q = $("query").value.toLowerCase().trim(),
    category = $("category").value;
  visible = list
    .filter(
      (a) =>
        (!category || group(a) === Number(category)) &&
        [
          a.vendor_name,
          a.invoice_number,
          a.description,
          a.invoice_date,
          a.reason,
          finding ? label(a) : "",
        ]
          .join(" ")
          .toLowerCase()
          .includes(q),
    )
    .sort((a, b) => Number(value(a) - value(b)) * (descending ? -1 : 1));
  $("title").innerHTML =
    {
      overview: "Audit findings",
      invoices: "Source invoices",
      controls: "Verified controls",
    }[view] +
    " <span>" +
    visible.length +
    "</span>";
  $("export").disabled = !visible.length;
  $("rows").innerHTML = visible.length
    ? `<div class="line cols"><span>Vendor</span><span>Invoice</span><span>${invoice ? "Sector" : finding ? "Category" : "Check"}</span><span>${invoice ? "Invoice date" : "Line item"}</span><button id="sort">${invoice ? "Total" : "Amount"} ${descending ? "↓" : "↑"}</button></div>` +
      visible
        .map((a, i) => {
          const initials = a.vendor_name
            .split(/\s+/)
            .slice(0, 2)
            .map((s) => s[0])
            .join("")
            .toUpperCase();
          const c = invoice ? 0 : finding ? group(a) : 3;
          return `<button class="line item" data-index="${i}"><span class="vendor"><b class="c${docs.findIndex((d) => d.vendor_name === a.vendor_name) % 5}">${escape(initials)}</b><strong>${escape(a.vendor_name)}</strong></span>
 <span class="id">${escape(a.invoice_number)}</span><span class="tag c${c}">${escape(invoice ? a.vertical : finding ? label(a) : "Catch weight")}</span>
 <span class="desc">${escape(invoice ? a.invoice_date : a.description)}</span><strong class="num">${money(value(a))}</strong>${icon("arrow")}</button>`;
        })
        .join("")
    : '<p class="empty">' +
      (list.length
        ? "No matches. Try another search or filter."
        : finding
          ? "No findings for these invoices. Check the source rows and history."
          : "No verified catch-weight controls in this audit.") +
      "</p>";
  if ($("sort"))
    $("sort").onclick = () => {
      descending = !descending;
      render();
    };
}
document
  .querySelectorAll("nav button")
  .forEach((b) => (b.onclick = () => switchView(b.id)));
$("legend").onclick = (e) => {
  const b = e.target.closest("button");
  if (b) {
    switchView("overview");
    $("category").value = b.dataset.group;
    render();
    $("title").scrollIntoView({ block: "nearest" });
  }
};
$("query").oninput = render;
$("category").onchange = render;
$("export").onclick = () => {
  const data = visible.map((a) => ({
    Vendor: a.vendor_name,
    Invoice: a.invoice_number,
    Date: a.invoice_date ?? "",
    Category: view === "overview" ? label(a) : (a.vertical ?? "Control"),
    Description: a.description ?? "",
    USD: (Number(value(a)) / 100).toFixed(2),
    Evidence: a.explanation ?? a.reason ?? "",
    Baseline: a.baseline_invoice_number ?? "",
  }));
  const url = URL.createObjectURL(
    new Blob([Papa.unparse(data, { escapeFormulae: true })], {
      type: "text/csv;charset=utf-8",
    }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = "bill-diff-" + (demo ? "sample-" : "") + view + ".csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
const modal = $("modal");
function show(title, body) {
  $("dialog-title").textContent = title;
  $("content").innerHTML = body + '<p id="status" role="status"></p>';
  modal.showModal();
  modal.scrollTop = 0;
}
$("close").onclick = () => modal.close();
$("info").onclick = () =>
  show(
    "Potential recovery",
    `<p>Gross findings of ${money(report.gross_overcharge_cents)} less ${money(report.credited_offset_cents)} in matched credits. Review each amount against your original documents before requesting credit.</p><p>Category percentages use the gross total. Select a category to filter the ledger.</p>`,
  );
const filmUrl = new URL("../docs/Bill-Diff-Walkthrough.mp4", import.meta.url).href;
const posterUrl = new URL("../docs/walkthrough.webp", import.meta.url).href;
modal.addEventListener("close", () => {
  modal.querySelector("video")?.pause();
  modal.classList.remove("cinema");
});
$("help").onclick = () => {
  show(
    "Audit guide",
    '<button class="primary" id="watch">Watch walkthrough · 1 min 06 sec</button><h3>Compare invoices</h3><p>Choose New audit and include past invoices alongside current ones. Use structured JSON, CSV or up to three text PDFs. Scanned images need OCR first.</p><h3>Check the evidence</h3><p>Open an invoice to verify its rows. Open a finding to see the calculation and copy a credit request. Controls explain weight changes excluded from the total.</p><h3>Keep a record</h3><p>Export CSV saves the current filtered list. Imports stay in memory until you replace them or reload. Email and plan previews are separate actions.</p>',
  );
  $("watch").onclick = () => {
    modal.classList.add("cinema");
    show("Bill-Diff walkthrough", `
      <video aria-label="Invoice review and browser architecture" controls playsinline preload="none"></video>
      <div class="chapters" aria-label="Video chapters">
        <button data-time="0">00:00 · The price change</button>
        <button data-time="6">00:06 · Import</button>
        <button data-time="18">00:18 · Review</button>
        <button data-time="29">00:29 · Calculation</button>
        <button data-time="35">00:35 · Draft and export</button>
        <button data-time="48">00:48 · Architecture</button>
      </div>
      <a download id="save-film">Download MP4</a>`);
    const player = modal.querySelector("video");
    player.poster = posterUrl;

    $("save-film").href = filmUrl;
    const start = () => player.play().catch(() => {
      if (modal.open && player.isConnected) {
        $("status").textContent = "Use the player controls or download the MP4 to watch.";
      }
    });
    // A local URL also supports chapter jumps on hosts without byte ranges.
    const request = new AbortController();
    let localUrl;
    let chapter = 0;
    modal.addEventListener("close", () => {
      request.abort();
      if (localUrl) URL.revokeObjectURL(localUrl);
      player.removeAttribute("src");
      player.load();
    }, { once: true });
    modal.querySelectorAll("[data-time]").forEach((button) => {
      button.onclick = () => {
        chapter = Number(button.dataset.time);
        if (player.readyState >= 1) {
          player.currentTime = chapter;
          start();
        }
      };
    });
    $("status").textContent = "Loading walkthrough…";
    fetch(filmUrl, { signal: request.signal })
      .then((response) => {
        if (!response.ok) throw Error("Video unavailable");
        return response.blob();
      })
      .then((blob) => {
        if (request.signal.aborted) return;
        $("status").textContent = "";
        localUrl = URL.createObjectURL(blob);
        player.addEventListener("loadedmetadata", () => {
          player.currentTime = chapter;
        }, { once: true });
        player.src = localUrl;
        start();
      })
      .catch(() => {
        if (!request.signal.aborted) $("status").textContent = "Could not load the video. Try the MP4 download.";
      });
  };
};
$("new").onclick = () => {
  show(
    "New audit",
    `<p>Include previous invoices for comparison. Running an audit replaces the current results.</p><label id="drop">${icon("upload")}<strong>Drop files or browse</strong>PDF (up to 3), CSV or JSON · USD<input type="file" id="files" multiple accept=".pdf,.csv,.json"></label><p id="selection">Text PDFs only. Check extracted lines against the original.</p><div class="actions"><button class="outline" id="sample">Load sample</button><button class="primary" id="run" disabled>Run audit</button></div>`,
  );
  let files = [];
  const select = (list) => {
    files = Array.from(list);
    $("selection").textContent = files.map((f) => f.name).join(", ");
    $("run").disabled = !files.length;
  };
  $("files").onchange = (e) => select(e.target.files);
  $("drop").ondragover = (e) => e.preventDefault();
  $("drop").ondrop = (e) => {
    e.preventDefault();
    select(e.dataTransfer.files);
  };
  $("sample").onclick = () => {
    audit(sample, true);
    modal.close();
  };
  const run = $("run"),
    status = $("status");
  run.onclick = async () => {
    run.disabled = true;
    status.textContent = "Reading files locally…";
    try {
      const input = await readFiles(files);
      if (run.isConnected && modal.open) {
        audit(input, false);
        modal.close();
      }
    } catch (error) {
      status.textContent = "Import failed. " + error.message;
      run.disabled = false;
    }
  };
};
$("plans").onclick = () => {
  show(
    "Plan preview",
    `<p>Local audits are free. Explore proposed monitoring plans. A preview does not create a mailbox or charge you.</p>
 <form><select aria-label="Plan" name="plan_tier"><option value="pro_79">Pro · $79/month</option><option value="bookkeeper_249">Bookkeeper · $249/month</option></select><input name="org_slug" placeholder="Organisation slug" aria-label="Organisation slug" required pattern="[a-z0-9][a-z0-9\\-]{1,48}"><button class="primary">Preview</button></form>`,
  );
  const status = $("status");
  modal.querySelector("form").onsubmit = (e) => {
    e.preventDefault();
    const fields = new FormData(e.target);
    const slug = String(fields.get("org_slug"));
    if (!/^[a-z0-9][a-z0-9-]{1,48}$/.test(slug)) {
      status.textContent = "Enter a valid organisation slug.";
      return;
    }
    const price = fields.get("plan_tier") === "bookkeeper_249" ? "$249/month" : "$79/month";
    status.textContent = "Preview only · " + price + " · audit-" + slug + "@bill-diff.io";
  };
};
$("rows").onclick = (e) => {
  const row = e.target.closest("[data-index]");
  if (!row) return;
  const a = visible[row.dataset.index];
  const heading = a.vendor_name + " · " + a.invoice_number;
  if (view === "invoices") {
    show(
      heading,
      `<p>${escape(a.invoice_date)} · ${escape(a.document_type)} · ${money(value(a))}</p>` +
        a.lines
          .map(
            (l) =>
              `<p>${escape(l.description)}<br>${escape(l.quantity)} × $${escape(l.billed_unit_price)} · $${escape(l.billed_extended)}</p>`,
          )
          .join(""),
    );
    return;
  }
  const evidence = `<h3>${escape(a.description)}</h3><p>${escape(a.explanation ?? a.reason)}</p><p>Page ${escape(a.page_number)} · ${a.line_number == null ? "Document" : "Line " + escape(a.line_number)} · ${money(value(a))}</p>`;
  if (view === "controls") {
    show(heading, evidence);
    return;
  }
  const related = report.anomalies.filter(
    (x) =>
      x.invoice_number === a.invoice_number && x.vendor_name === a.vendor_name,
  );
  const [draft] = emitDisputeEmails(related, {
    buyerOrgName: "[Organisation]",
    apContactName: "[Name]",
    apReplyToEmail: "[Reply address]",
  });
  show(
    heading,
    evidence +
      `<details><summary>Credit draft · ${money(draft.disputed_amount_cents)}</summary><p>Includes all findings on this invoice before credits. Verify amounts, contact details and payment wording.</p><textarea aria-label="Draft" rows="10" id="body"></textarea>
 <div class="actions"><button class="outline" id="copy">Copy draft</button>${demo ? "" : '<button class="primary" id="mail">Open email</button>'}</div>
 <p>${demo ? "Sending is disabled for sample data." : "Review the draft and choose a verified recipient in your email client. Nothing is sent by Bill-Diff."}</p></details>`,
  );
  const status = $("status"),
    body = $("body");
  body.value = draft.text_body;
  $("copy").onclick = async () => {
    try {
      await navigator.clipboard.writeText(body.value);
      status.textContent = "Draft copied.";
    } catch {
      body.select();
      status.textContent = "Copy the selected text manually.";
    }
  };
  if (demo) return;
  const subject = "Invoice review · " + a.invoice_number.replace(/[\r\n]/g, "");
  $("mail").onclick = () =>
    (location.href =
      "mailto:?subject=" +
      encodeURIComponent(subject) +
      "&body=" +
      encodeURIComponent(body.value));
};
audit(sample, true);
