![Bill-Diff browser pipeline from invoice files to review and verified controls](docs/workflow.svg)

# Bill-Diff

**Find the line that changed before approving the bill.** Bill-Diff compares vendor invoices in your browser and shows the calculation behind each flag. Review a rate increase, a smaller pack at the same price, an unexpected fee, a calculation error or a possible repeat bill.

[Run locally](#run-locally) · [Sample data](fixtures/sample_90d_invoices.json) · [Detection rules](#detection-rules) · [Edge setup](docs/edge.md) · [Launch playbook](web/LAUNCH_PLAYBOOK.md) · [CI](https://github.com/SativusCrocus/Bill-Diff/actions)

## Watch the original walkthrough

[![Same price, smaller case. Watch the Bill-Diff audit in 66 seconds.](docs/walkthrough.webp)](https://raw.githubusercontent.com/SativusCrocus/Bill-Diff/main/docs/Bill-Diff-Walkthrough.mp4)

[Watch or download the 1080p recording](https://raw.githubusercontent.com/SativusCrocus/Bill-Diff/main/docs/Bill-Diff-Walkthrough.mp4) · [Read the walkthrough](docs/walkthrough.md)

Follow one sample invoice from import to a $128 finding. The final section shows how the browser compares line items and where the optional API fits. This film shows the earlier workspace. The new two-invoice screen and optional cloud services are described below.

## Try the sample

[Desktop view](docs/desktop.webp) · [Mobile view](docs/mobile.webp)

![Audit overview showing potential recovery, category amounts and the invoice ledger](docs/desktop.webp)

Start with two [redacted Sysco invoice extracts](docs/sample-sources.md). They contain different products. Choose **Try a simulated price change** to see the free preview with three ranked findings. The worker returns only the second finding in full. If there is only one finding, it stays locked. These are review prompts, never guaranteed recoveries.

**Pro ($79/month)** opens item evidence, neutral credit requests and exports. **Bookkeeper Partner ($249/month)** adds a white-label savings PDF. A **$15/month pause** retains the ledger and suspends monitoring. The checkout buttons and cloud features need [provider configuration](docs/edge.md). No live accounts are created by this repository.

The [original fixture](fixtures/sample_90d_invoices.json) still exercises the legacy engine with 17 invoices. Its $5,842.80 regression total is separate from the free sample.

## Run locally

Use Node.js 22.13+ on the 22.x line or Node.js 24 with npm. The browser audit works without a server account or API key.

```sh
git clone https://github.com/SativusCrocus/Bill-Diff.git
cd Bill-Diff
npm ci
npm run dev
```

Open the local URL printed by Vite. Drop your files, then choose **Scan invoices**. Free scans accept two documents, including those inside JSON arrays. The most recent result persists on the device until cleared or replaced. Include historical invoices from the same vendor for rate comparisons.

| Input | What to provide |
| --- | --- |
| JSON | One [RawInvoiceDocument](src/types.ts) or an array matching the [fixture](fixtures/sample_90d_invoices.json). Use this for quotes and credit memos. |
| CSV | One row per line with the headers below. Totals are derived from extensions, so independent invoice totals need JSON. |
| PDF | One invoice per PDF, up to 30 pages and 15 MB per file. Use tabular rows with description, quantity, unit, price and extension. Sparse documents trigger on-device English OCR. Check extracted rows and page references against the original, especially for multi-page files. |

```csv
vendor_name,invoice_number,invoice_date,vertical,description,quantity,uom,billed_unit_price,billed_extended
Paper Mill,P-101,2026-10-01,staples,Receipt rolls,10,EA,4.00,40.00
Paper Mill,P-102,2026-11-01,staples,Receipt rolls,10,EA,4.50,45.00
```

Use USD amounts and ISO dates. The workspace does no currency conversion.

## Detection rules

| Stage | What happens |
| --- | --- |
| [Extraction](src/worker/pdf.ts) | PDF.js extracts text in a worker. Tesseract loads on demand below 120 selectable characters per page. Cloud rescue requires consent and Turnstile. Review split, scanned and handwritten rows manually. |
| [Normalisation](src/normalizer.ts) | Convert packs to base units, check actual weights and match related items. The engine uses integer cents and fixed-point quantities. |
| [Checks](src/checksum_gate.ts) | The receipt flags positive discrepancies over five cents after rebates and allowances. The legacy engine keeps its original two-cent line tolerance. Check the separate credit balances before sending a request. |
| [Comparison](src/diff_engine.ts) | Compare with quotes or historical minimums over 90 days for staples, labour and freight, or 365 days for software and utilities. The included diesel series is static. |
| [Shield](src/diff/shield.ts) | Flag duplicate lines, pack reductions, new fee candidates and staple price increases above 4%. Commodity movements require manual selection for a draft. Repeated identical deliveries and unseen fee contracts still need human review. |
| [Receipt](src/worker/audit.ts) | The worker saves the report in IndexedDB before redacting the free response. This limits UI disclosure. A device owner can inspect storage and local code. |
| [Edge](worker/index.ts) | Stripe verification, billing portal, OCR rescue, signed webhooks, email intake, a rolling 365-day supplier ledger and Resend alerts. Forwarded invoices are processed remotely. |

## Legacy local API

The [FastAPI service](backend/main.py) is retained for local development and does not implement the new edge routes. Keep it on loopback. It is not a multi-user production deployment. Signed inbound email can store limited metadata in SQLite; keep that database outside any public web root and restrict access.

```sh
python3.11 -m venv .venv
source .venv/bin/activate
python -m pip install --require-hashes -r requirements-dev.txt
python -m pytest -q
uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

- The parsing endpoint enforces a store flag and uses local parsing.
- Plan preview is read-only. It cannot update an account, charge a card, or provision an inbox.
- The legacy send route returns HTTP 410 even if old SMTP environment variables remain configured. The browser offers an editable draft in your own email client. Bill-Diff never sends it.
- Inbound email is disabled unless an operator configures distinct per-tenant secrets in the server-only `BILL_DIFF_WEBHOOK_SECRETS` JSON object. A trusted provider adapter signs the raw body using HMAC-SHA256 over the UTF-8 bytes of `bill-diff:webhook:v1\n<tenant>\n<unix-seconds>\n<delivery-id>\n` followed by that body. Send the values as `X-Bill-Diff-Tenant`, `X-Bill-Diff-Timestamp`, `X-Bill-Diff-Delivery`, and `X-Bill-Diff-Signature` (the last as `sha256=<lowercase hex>`). Use a distinct random secret of at least 32 characters per tenant, out of source control. The API checks a five-minute timestamp window, exact mailbox ownership, a 1 MB cap, and duplicate delivery IDs for 24 hours. No provider is configured by default.
- The [launch playbook](web/LAUNCH_PLAYBOOK.md) describes proposed services. Prices and performance claims there are planning assumptions.

## Verification

```sh
npm test
npm run build
npm run build:lib
npm run edge:check
```

The Vite build writes static assets to `dist/web`. The library entry is `dist/src/index.js`. The [engine tests](tests/bill_diff.test.ts) check the sample amount, thresholds and controls. The [API tests](tests/test_backend.py) use temporary databases.
