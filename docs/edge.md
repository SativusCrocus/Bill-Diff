# Edge setup and release checks

Use a separate staging origin, test-mode Stripe account, isolated Supabase project, sandbox inboxes and synthetic data. No external service is created by installing dependencies, running tests or building the app.

## Browser and edge

1. Use Node 22.13+ or 24, then run `npm ci`, `npm test`, `npm run build` and `npm run edge:check`. The prebuild copies pinned English OCR assets from node_modules to the static build. Vite alone supports the free local scan. Run `npx wrangler dev` after building to exercise edge routes. Configure SITE to match the exact URL the browser uses, with no trailing slash.
2. Create an isolated Supabase database. Apply [001_init.sql](../supabase/migrations/001_init.sql) once using the SQL editor or the migration runner. The tables use RLS with no browser policies. Only the server uses PostgREST and the service role key. Verify that anon cannot read tables or call the four RPCs. Use backups before changing an existing installation.
3. Create an INBOX KV namespace and replace the zero placeholder in [wrangler.toml](../wrangler.toml). Bind a custom HTTPS origin and configure Email Routing for bills.billdiff.com with a catch-all to this Worker. Verify ownership and MX settings first. Use a verified Resend sending domain. Validate SPF/DKIM and rate limits with your mail gateway. Only accept authorised distributor forwards at the gateway. Knowledge of the alias alone does not authenticate a sender.
4. Store server settings with Wrangler secrets or a managed deployment secret store. For local development use an ignored .dev.vars file. Never send server secrets to Vite. The public values in [.env.example](../.env.example) belong in web/.env.local or the frontend build environment. Rebuild on changes.
5. Enable a Turnstile widget for your exact hostname. Set OCR_ENABLED to yes only after approving the provider agreement, spend limits, processing geography and retention policy. Without this setting, browser rescue and forwarded OCR remain disabled.

| Worker setting | Required value |
| --- | --- |
| SITE | Canonical origin including scheme |
| SIGNING_SECRET | Independent random high-entropy value, at least 32 bytes. Rotation invalidates tokens and pending links. |
| SUPABASE_URL, SUPABASE_SERVICE_KEY | Supabase project URL and server-only service role JWT |
| STRIPE_SECRET, STRIPE_WEBHOOK_SECRET | Matching mode API secret and endpoint signing secret |
| PRO_PRICE, PARTNER_PRICE, PAUSE_PRICE | Monthly USD price IDs for 79, 249 and 15 dollars |
| PRO_LINK_ID, PARTNER_LINK_ID | Stripe plink identifiers, separate from public payment URLs |
| FROM, RESEND_KEY | Verified sender and restricted sending key |
| MISTRAL_KEY, TURNSTILE_SECRET, OCR_ENABLED | OCR credentials, anti-abuse secret and explicit opt-in |

## Payment Links

Create the three prices in Stripe. Export SITE, STRIPE_SECRET and the three price IDs into a trusted terminal. After approval to create **test** links run `node scripts/payment-links.mjs`. The script checks amount, mode, interval and currency first. Store returned plink IDs on the server and VITE_PRO_LINK and VITE_PARTNER_LINK in the frontend environment. Keep those URLs on buy.stripe.com. Use existing links when possible. Stripe idempotency does not prevent duplication indefinitely. The separately gated live invocation requires the --live option and live credentials.

The redirect must be `/unlocked?cs_id={CHECKOUT_SESSION_ID}` on SITE. The browser appends client_reference_id to the payment URL. The Worker fetches the completed session, expanded line items and active subscription. The URL reference is a correlation ID, never proof of purchase by itself. An access token is valid for 24 hours and tied to the local browser session. The Worker rechecks Stripe on each audit unlock. A redirect token cannot open the billing portal. The owner redeems a single-use link in the welcome email. A previous signed token can request another email for up to 90 days after expiry. New devices need an unused link. Opening a link on another device cannot move previous IndexedDB data.

Configure Stripe Customer Portal to allow cancellation and subscription changes to the pause price, with the intended proration policy. The app shows cumulative flagged USD and invoice payments first. The pause action uses a Stripe confirmation flow. Active pause retains existing records and stops monitoring. Users can go straight to manage or cancel. The counters are lifetime gross flagged amounts on forwarded invoices and USD invoice payments. They exclude local-only scans and do not account for subsequent refunds or recoveries.

Subscribe your webhook at /webhooks/stripe to checkout.session.completed, checkout.session.async_payment_succeeded, customer.subscription.updated, customer.subscription.deleted, invoice.payment_failed and invoice.paid. Use the same API version as worker/billing.ts. Replay identical signed events, then send events out of order. Verify one tenant per subscription, one payment increment, one welcome, no portal from a checkout token, removal of inactive aliases and successful restoration after repayment. Verify the inbox before enabling forwarding. Gmail may require independent mailbox confirmation. This Worker accepts PDF attachments and does not automatically approve forwarding confirmation mail.

## Data and limits

- The browser uses an English OCR worker only below 120 selectable characters per page on average. It requests consent for weak results, including confidence below 82%, more than one in four failed priced lines or no readable rows. The 150 ms preflight is a performance target. Large documents, cold startup and individual devices affect it. Inspect the bill-diff:text-gate performance measure.
- Rescue posts up to four rendered JPEG pages with explicit consent, a browser identifier and a fresh Turnstile token. The server checks action and hostname. PostgreSQL counts attempted pages per browser and also limits the hashed network address to four pages per UTC day. Shared networks can exhaust the latter. Resettable browser identifiers are not person-level identities. Apply provider and gateway budgets.
- Browser rescue sends inline images to mistral-ocr-4-1 for structured annotations. The Worker creates no provider file object and writes no raw images to database, KV or logs. The browser times out at 60 seconds and upstream calls time out at 25 seconds. A timeout does not guarantee provider deletion. The requested $0.005/page is a budget assumption. Confirm actual pricing and deletion terms directly before enabling. Multi-page rescue requires consistent invoice identification on each page. The parser cannot reliably detect all handwriting.
- Forwarded email is a separate cloud workflow. The Worker accepts at most four PDF attachments and 7 MB of raw email. It stores structured ledger rows, credit balances, identifiers and account metadata. It keeps a 365-day comparison window relative to the newest invoice at ingest. This does not erase dormant accounts. Schedule retention and account deletion separately. Delivery hashes prevent repeats. Alerts require a line above $15 or above 3%. Review outbox failures and replay the same message after service recovery. No raw PDFs are retained by application code.
- A local Web Worker and IndexedDB separate presentation from computation. Browser owners can still inspect local storage or modify their code. Do not promise tamper-proof local secrecy. Server APIs must verify entitlements independently. Clear an audit on shared devices, and clear site data to remove sign-in and remembered CC fields.

## Release and rollback

Before production, replay signed webhooks in test mode, test an expired magic link, submit a deliberately unreadable page with and without consent, verify a matched credit suppresses duplicate recovery, and confirm the pause and cancellation screens with a Stripe test customer. Confirm sender restrictions, monitoring and the verified forwarding path. Deploy only after these gates pass. On rollback, disable new payment links and forwarding, set OCR_ENABLED off, restore the prior Worker version and matching static assets, and reconcile outstanding Stripe events. Preserve billing records and do not drop the migration or silently cancel subscriptions.

References include [Stripe Payment Links](https://docs.stripe.com/payment-links/url-parameters), [portal sessions](https://docs.stripe.com/api/customer_portal/sessions/create), [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/), [Mistral annotations](https://docs.mistral.ai/studio/document-processing/annotations) and [Resend idempotency](https://resend.com/docs/dashboard/emails/idempotency-keys).
