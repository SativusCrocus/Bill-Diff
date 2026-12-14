![Bill-Diff browser pipeline from invoice files to review and verified controls](docs/workflow.svg)

# Bill-Diff

**Find the line that changed before approving the bill.** Bill-Diff compares vendor invoices in your browser and shows the calculation behind each flag. Review a rate increase, a smaller pack at the same price, an unexpected fee, a calculation error or a possible repeat bill.

[Run locally](#run-locally) · [Sample data](fixtures/sample_90d_invoices.json) · [Detection rules](#detection-rules) · [API boundaries](#optional-api) · [CI](https://github.com/SativusCrocus/Bill-Diff/actions)

## Watch the walkthrough

[![Same price, smaller case. Watch the Bill-Diff audit in 66 seconds.](docs/walkthrough.webp)](https://raw.githubusercontent.com/SativusCrocus/Bill-Diff/main/docs/Bill-Diff-Walkthrough.mp4)

[Watch or download the 1080p recording](https://raw.githubusercontent.com/SativusCrocus/Bill-Diff/main/docs/Bill-Diff-Walkthrough.mp4) · [Read the walkthrough](docs/walkthrough.md)

Follow one sample invoice from import to a $128 finding. The final section shows how the browser compares line items and where the optional API fits. Open **Audit guide → Watch walkthrough** in the app to jump to a chapter.

## Try the sample

[Desktop view](docs/desktop.webp) · [Mobile view](docs/mobile.webp)

![Audit overview showing potential recovery, category amounts and the invoice ledger](docs/desktop.webp)

The included dataset contains **17 invoices from six vendors**. It produces **nine findings** and **$5,842.80** in potential credits. This is a regression fixture. A flag needs review against the contract and original invoice before any payment decision.

For example, a case of mozzarella goes from six 5 lb packs to four. At $96 per case the unit cost rises from $3.20 to $4.80 per lb. The pack comparison catches the change even though the case price stays flat.

## Run locally

Use Node.js 22.13+ on the 22.x line or Node.js 24 with npm. The browser audit works without a server account or API key.

```sh
git clone https://github.com/SativusCrocus/Bill-Diff.git
cd Bill-Diff
npm ci
npm run dev
```

Open the local URL printed by Vite. Choose **New audit** to replace the sample with your files. Include historical invoices from the same vendor for rate comparisons.

| Input | What to provide |
| --- | --- |
| JSON | One [RawInvoiceDocument](src/types.ts) or an array matching the [fixture](fixtures/sample_90d_invoices.json). Use this for quotes and credit memos. |
| CSV | One row per line with the headers below. Totals are derived from extensions, so independent invoice totals need JSON. |
| PDF | Up to three text PDFs per import. Use tabular rows with description, quantity, unit, price and extension. Scans need OCR first. Check extracted rows and page references against the original, especially for multi-page files. |

```csv
vendor_name,invoice_number,invoice_date,vertical,description,quantity,uom,billed_unit_price,billed_extended
Paper Mill,P-101,2026-10-01,staples,Receipt rolls,10,EA,4.00,40.00
Paper Mill,P-102,2026-11-01,staples,Receipt rolls,10,EA,4.50,45.00
```

Use USD amounts and ISO dates. The workspace does no currency conversion.

## Detection rules

| Stage | What happens |
| --- | --- |
| [Extraction](web/pdf_worker.ts) | PDF.js extracts text in a worker. The [parser registry](src/compiler_cache.ts) tries known layouts and a generic table parser. The UI supplies no remote parsing transport. |
| [Normalisation](src/normalizer.ts) | Convert packs to base units, check actual weights and match related items. The engine uses integer cents and fixed-point quantities. |
| [Checks](src/checksum_gate.ts) | Compare line extensions within two cents and document totals within five cents. Pair eligible credit memos with earlier charges. |
| [Comparison](src/diff_engine.ts) | Compare with quotes or historical minimums over 90 days for staples, labour and freight, or 365 days for software and utilities. The included diesel series is static. |
| [Review](src/dispute_emitter.ts) | Group disputes by invoice. Verify the recipient, amount, credits and payment wording before using a draft. |

## Optional API

The [FastAPI service](backend/main.py) is for local development. Keep it on loopback. It is not a multi-user production deployment. Signed inbound email can store limited metadata in SQLite; keep that database outside any public web root and restrict access.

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
```

The Vite build writes static assets to `dist/web`. The library entry is `dist/src/index.js`. The [engine tests](tests/bill_diff.test.ts) check the sample amount, thresholds and controls. The [API tests](tests/test_backend.py) use temporary databases.
