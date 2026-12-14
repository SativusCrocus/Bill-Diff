# Same price. Smaller case.

[Watch the 66-second film](https://raw.githubusercontent.com/SativusCrocus/Bill-Diff/main/docs/Bill-Diff-Walkthrough.mp4) · [Back to Bill-Diff](../README.md)

The film uses [sample data](../fixtures/sample_90d_invoices.json), on-screen instructions and instrumental music. This text version follows each action.

**00:00 — The price change**
A case of mozzarella still costs $96. The supplier used to pack six 5 lb bags per case. The latest invoice lists four. That takes the cost per pound from $3.20 to $4.80, a 50% increase.

**00:06 — Import and results**
Choose **New audit**, select the sample JSON file and press **Run audit**. You can also choose **Load sample**. The overview shows 17 invoices from six vendors. Nine findings total $5,842.80 in potential credits. These figures describe the example dataset. They do not establish what a supplier owes.

**00:18 — Review**
Select **Pack reduction** in the breakdown, then open the US Foods line. Invoice USF-44392 shows the smaller case. The comparison points back to invoice USF-44010. Check the original invoices and the contract to see whether the change was agreed.

**00:29 — Calculation**
The buyer received 4 cases × 20 lb, or 80 lb. At the earlier rate, 80 lb would cost $256. The new bill is $384. The $128 difference is the amount to investigate.

**00:35 — Draft and export**
Expand **Credit draft** to see a proposed request. Verify the figures and payment wording, then copy and edit the draft. Bill-Diff sends no email. Close the detail window and select **Export CSV**. With the filter still active, the export contains one finding, its explanation and the earlier invoice number.

**00:48 — Architecture**
The browser reads structured JSON, parses CSV with Papa Parse or extracts text from PDFs with PDF.js and its worker. The TypeScript engine normalises pack sizes and quantities, checks line extensions and totals, and compares effective rates with earlier invoices or quotes. The workspace displays findings and prepares drafts and exports locally. The optional FastAPI service uses SQLite and can handle signed inbound email metadata when configured. The local comparison works independently of that service.

**01:00 — Try it**
[Run Bill-Diff locally](../README.md#run-locally) and try a different category in the sample.
