import { publicPair } from "./examples";
import { shield, present, type Plan } from "../diff/shield";
import { vault } from "./vault";
import { limit } from "./rules";
import type { Parsed } from "./pdf";
// @ts-expect-error CSV and JSON adapter shared with the legacy importer.
import { readFiles } from "../../web/imports.js";
import type { RawInvoiceDocument as Doc } from "../types";
export async function sample() {
  const source = (await import("../../fixtures/sample_90d_invoices.json"))
    .default;
  const docs = structuredClone(source.slice(1, 3)) as Doc[];
  for (const [i, d] of docs.entries()) {
    delete d.vendor_ar_email;
    for (const [j, price] of [i ? 46 : 40, i ? 90 : 80].entries()) {
      d.lines.push({
        line_number: j + 3,
        line_type: "PRODUCT",
        vendor_sku: "DEMO-" + j,
        description: ["Thermal receipt rolls", "Compostable food boxes"][j],
        quantity: 2,
        billed_unit_price: price,
        billed_extended: price * 2,
      });
      d.total_stated += price * 2;
    }
  }
  return docs;
}
export type Command = {
  id: string;
  token?: string;
  action: "scan" | "public" | "sample" | "restore" | "delete";
  files?: File[];
  pdfs?: Parsed[];
};
export async function run(c: Command) {
  if (c.action === "delete") {
    await vault(c.id, null);
    return null;
  }
  let plan: Plan = "free";
  if (c.token) {
    try {
      const res = await fetch("/api/access", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + c.token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ local_session_id: c.id }),
      });
      if (res.ok) plan = ((await res.json()) as { plan: Plan }).plan;
    } catch {
      plan = "free";
    }
  }
  if (c.action === "restore") {
    const audit = await vault(c.id);
    return audit ? present(audit, plan) : null;
  }
  const docs: Doc[] =
    c.action === "public"
      ? publicPair
      : c.action === "sample"
        ? await sample()
        : [
            ...(c.pdfs ?? []).map((p) => p.doc),
            ...(c.files?.length ? await readFiles(c.files) : []),
          ];
  limit(docs.length, plan === "pro" || plan === "partner");
  if (
    !docs.length ||
    docs.some((d) => !d.lines.length || d.lines.length > 1000)
  )
    throw Error("Check invoice line counts.");
  if (
    new Set(
      docs.map((d) =>
        JSON.stringify([d.vendor_name, d.invoice_number, d.document_type]),
      ),
    ).size !== docs.length
  )
    throw Error("The same invoice appears twice. Remove the repeated file.");
  const audit = {
    ...shield(docs),
    handwritten: c.pdfs?.some((p) => p.handwritten),
    sample: c.action === "sample",
    publicExample: c.action === "public",
  };
  await vault(c.id, audit);
  return present(audit, plan);
}
