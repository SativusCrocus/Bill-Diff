> Historical launch concepts. Pricing, outreach claims and proposed integrations are unverified. See the README for implemented features.

# bill-diff User Acquisition & Launch Playbook

## Core Wedge & Conversion Funnel
- **Hero Hook**: *"Drop 3 Months of Vendor PDFs — Find Hidden Overcharges in 10 Seconds."*
- **Zero-Trust Moat**: *"100% Local Browser Math — Your Invoices Never Leave Your Device."* All PDF text extraction (`pdfjs-dist` Web Worker) and deterministic BigInt diffing run strictly client-side on the free tier.
- **Pricing Ladder**:
  - **Free Local Scan ($0/mo)**: Unlimited local 3-PDF manual drops, catch-weight false-positive suppression, instant `mailto:` AR credit-memo drafts.
  - **Pro Continuous Monitor ($79/mo)**: Dedicated `audit-[org]@bill-diff.io` forwarding inbox, automated US EIA weekly diesel index (`PET.EMD_EPD2D_PTE_NUS_DPG.W`) checks, unlimited PDFs, reviewed email drafts (no live dispatch).
  - **Bookkeeper Multi-Client ($249/mo)**: Unlimited client inboxes (`audit-[client]@bill-diff.io`), bulk multi-vendor tracking, client-ready recovery ledgers across entire CAS portfolios.

---

## Direct Outreach Scripts

### 1. Independent Restaurant Operators (Sysco / US Foods / Regional Broadliners)
**Subject**: Quick check on your last 90 days of Sysco / US Foods PDFs

Hi {{FirstName}},

Broadline distributors quietly shrink pack sizes—like mozzarella dropping from `6/5 LB` (30 lb/case) to `4/5 LB` (20 lb/case) at the exact same `$96.00/case` invoice line—and creep chicken/dairy unit costs 3–12% between quarterly reviews. Because the case price stays `$96`, your AP clerk approves it without blinking, even though your cost per pound just jumped 50% (`$3.20/lb → $4.80/lb`).

We built a free, zero-signup browser tool (**bill-diff**) where you drop 3 vendor PDFs right into your browser—nothing ever leaves your device—and in under 10 seconds it:
- Normalizes every case to `/lb` and `/gal` to catch shrinkflation and price creep
- Automatically suppresses catch-weight items like beef brisket (`Actual_Weight × $/lb`) so you never waste time on false positives
- Writes the exact AR credit-memo email releasing the undisputed balance while holding the overcharge

Try it free with zero login at `https://bill-diff.io` (or click **"Run 90-Day Multi-Vertical Demo"** to see `$5,842.80` in real overcharges caught in 10ms).

Best,
{{SenderName}}

---

### 2. Regional LTL Freight Shippers & Ops Managers
**Subject**: Are your LTL carriers padding fuel surcharges & liftgate fees?

Hi {{FirstName}},

When US EIA weekly retail diesel (`PET.EMD_EPD2D_PTE_NUS_DPG.W`) holds flat at `$3.80/gal`, LTL carriers still quietly bump fuel surcharges from `22.0%` to `25.88%` (`+$38.80` per shipment) and slip `$135.00` liftgate accessorials onto dock-to-dock lanes that never had them before.

We built **bill-diff** so shipping and AP teams can drop carrier PDFs into a local browser tab (100% client-side, zero ERP integration) and automatically:
1. Benchmark every fuel surcharge against weekly US EIA diesel + a 5.0% deadband.
2. Flag any net-new accessorial fee that had zero occurrences across your prior bills.
3. Draft a ready-to-send AR dispute email releasing the undisputed linehaul balance (`$1,220.00`) while requesting a credit memo for the `$173.80` overcharge.

Run a free 3-PDF local check at `https://bill-diff.io`. If you want every carrier bill audited automatically before payment, Pro is `$79/mo` via your own `audit-[org]@bill-diff.io` forwarding address.

Best,
{{SenderName}}

---

### 3. Fractional Bookkeepers & CAS Accounting Firms
**Subject**: Free client invoice audit tool (instant cash savings, zero QBO setup)

Hi {{FirstName}},

Want an easy way to find `$1,000–$5,000+` in hidden vendor overcharges during a new CAS client onboarding—without connecting QuickBooks or uploading confidential PDFs to a cloud server?

We built **bill-diff**, a zero-signup browser tool that diffs vendor PDFs line-by-line right inside your browser (`pdfjs-dist` Web Worker). In 10 seconds it flags:
- Pack-size shrinkflation (`6/5 LB → 4/5 LB` at the same case price, even when the vendor changes the SKU)
- Silent SaaS seat renewal hikes (`+$3,150.00`) and utility peak-demand `kW` spikes (`+$391.00`)
- Horizontal math errors (`+$100.00`) and near-duplicate contractor re-bills (`HVAC-389` vs `HVAC-389-A`, `+$1,480.00`)

Your team can use the free local scanner indefinitely to impress clients with instant cash recoveries. When you want continuous monitoring across your whole client roster, our **Bookkeeper Multi-Client ($249/mo)** plan gives every client their own `audit-[client]@bill-diff.io` forwarding inbox.

Test the 90-day multi-vertical demo (`$5,842.80` found) here: `https://bill-diff.io`

Best,
{{SenderName}}

---

## Ready-to-Post Community Breakdowns

### Post 1: `r/restaurantowners`
**Title**: PSA: Check your Sysco/US Foods mozzarella & dairy lines for the `6/5 LB → 4/5 LB` shrinkflation trap (exact math inside)

Body:
> If you only glance at the extended case price when approving broadline food invoices, you're almost certainly missing shrinkflation.
>
> Here's an exact trap we keep seeing on shredded mozzarella invoices:
> - **Sept & Oct invoices**: `Mozzarella Whole Milk Shredded 6/5 LB` (30 lb/case), 4 cases @ `$96.00/case` = `$384.00` (**`$3.20/lb`**).
> - **Nov invoice**: Vendor quietly swaps the SKU and ships `4/5 LB` (20 lb/case), 4 cases @ `$96.00/case` = `$384.00` (**`$4.80/lb`**).
>
> The invoice total is identical (`$384.00`). Even QuickBooks thinks nothing changed because the case price is still `$96.00` and the SKU changed. In reality, you lost 40 pounds of cheese—a **+50% effective price hike (`+$128.00` overcharge on a single line)**.
>
> The other headache with generic invoice checkers is **catch-weight items** (like whole beef brisket). A 2-case brisket order weighs `58.4 lb` one week and `63.2 lb` the next; naive case-price math flags it as a false positive every time.
>
> I built a free browser-only tool (`bill-diff.io`) that parses compound pack sizes (`6/5 LB`, `4/10 LB`, `12/16 OZ`) to `/lb`, verifies `Actual_Weight × $/lb` to suppress catch-weight false positives, and drafts the credit-memo email for your rep—100% locally in your browser so your invoices never leave your computer. Curious what other silent pack-size swaps folks here have caught lately?

---

### Post 2: `r/Bookkeeping`
**Title**: Why header-only AP tools miss `$5,800+` in 90 days of SMB vendor bills (and a free local-browser diff checklist)

Body:
> Most AP automation tools (Bill.com, Dext, QBO OCR) only verify the header total and vendor name. When we audited 90 days of multi-vertical SMB bills line-by-line, header-only tools missed **\$5,842.80** across 5 silent patterns:
> 1. **Pack-size shrinkflation with SKU swap**: `6/5 LB → 4/5 LB` at the same `$96.00/case` (`+$128.00` hidden overcharge).
> 2. **Horizontal extension math errors**: `12 HR × $140.00/hr` billed as `$1,780.00` instead of `$1,680.00` (`+$100.00`), stacked on top of an unapproved labor rate hike (`$110 → $140/hr`, `+$360.00`).
> 3. **Near-duplicate contractor re-bills**: `HVAC-389` (`$1,480.00`, Nov 10) re-submitted 2 days later as `HVAC-389-A` (`$1,480.00`, Nov 12)—bypasses exact invoice-number duplicate checks.
> 4. **Stealth accessorials & fuel surcharge creep**: A `$135.00` liftgate fee appearing after 2+ clean prior bills, plus fuel surcharge creeping above weekly US EIA diesel (`PET.EMD_EPD2D_PTE_NUS_DPG.W`).
> 5. **Annual SaaS & utility demand creep**: Enterprise seats jumping `$100 → $121/seat` (`+$3,150.00`) and electric peak demand jumping `$18.00 → $22.60/kW` (`+$391.00`).
>
> For anyone running a CAS practice who wants to deliver an instant cash-savings audit during client onboarding without uploading client PDFs to a third-party server, I put the deterministic line-item diff engine online as a free 100%-local browser tool (`bill-diff.io`, runs in `pdfjs-dist` Web Worker). Happy to share the exact unit-normalization regexes if anyone wants to build this into their own workflow.

---

### Post 3: `r/supplychain`
**Title**: Auditing LTL fuel surcharges against EIA `PET.EMD_EPD2D_PTE_NUS_DPG.W` + catching silent pack-size shrinkflation

Body:
> Two silent margin leaks we've been tracking across regional LTL and wholesale procurement bills:
>
> 1. **LTL Fuel Surcharge Drift**: Carriers tie surcharges to the US EIA weekly retail on-highway diesel index (`PET.EMD_EPD2D_PTE_NUS_DPG.W`), yet when diesel holds flat at `$3.80/gal`, billed surcharges quietly drift from `22.0%` to `25.88%` (`+$38.80` on a `$1,000` linehaul)—often paired with a net-new `$135.00` liftgate fee on a dock-to-dock lane that had zero liftgate charges on prior invoices.
> 2. **Compound Pack-Size Shrinkflation**: Wholesale suppliers changing `6/5 LB` to `4/5 LB` (often under a slightly altered SKU) while keeping the `$96.00/case` price flat. Without normalizing `Case_Qty × Pack_Count × Pack_Size` to base units (`/lb`, `/gal`) and clustering by stripped description tokens + base UOM, ERPs completely miss the 50% unit-cost jump (`+$128.00` on 4 cases).
>
> Tip for dispute recovery: never hold the entire invoice. Send a short AR credit-memo email that explicitly **releases the undisputed balance** (e.g., `$1,220.00` linehaul + indexed fuel) on net terms while isolating only the `$173.80` variance with PDF page/line citations—AR teams clear credits 3× faster when the undisputed cash isn't held hostage.
>
> We open-tested this exact deterministic engine in a zero-upload browser tool (`bill-diff.io`) if you want to run a quick 90-day check on your own PDFs locally.
