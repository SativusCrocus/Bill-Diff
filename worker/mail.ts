import PostalMime from "postal-mime";
import type { ForwardableEmailMessage } from "@cloudflare/workers-types";
import { alertable, shield } from "../src/diff/shield";
import type { RawInvoiceDocument as Doc } from "../src/types";
import { db, tenant, hash, send, check, encode, type Env } from "./core";
import { annotate } from "./ocr";
import { formatCents } from "../src/normalizer";
export function rolling(history: Doc[], doc: Doc) {
  const key = (d: Doc) =>
    JSON.stringify([
      d.vendor_name.toLowerCase(),
      d.invoice_number,
      d.document_type,
    ]);
  const now = Math.max(
    ...history.map((d) => Date.parse(d.invoice_date)),
    Date.parse(doc.invoice_date),
  );
  check(
    Number.isFinite(now) &&
      now <= Date.now() + 86400000 &&
      Date.parse(doc.invoice_date) >= now - 365 * 86400000,
    "Invalid ledger date",
    422,
  );
  const prior = history.filter(
    (d) => Date.parse(d.invoice_date) >= now - 365 * 86400000,
  );
  const repeat = prior.some((d) => key(d) === key(doc));
  const documents = repeat ? prior : [...prior, doc];
  const audit = shield(documents, true);
  const items =
    repeat || doc.document_type !== "INVOICE"
      ? []
      : audit.rows.filter(
          (f) =>
            f.vendor === doc.vendor_name && f.invoice === doc.invoice_number,
        );
  const alerts = items.filter(alertable);
  return {
    documents,
    unspent: audit.credits.filter((c) => c.remaining > 0),
    delta: items.reduce((v, i) => v + i.cents, 0),
    alerts,
  };
}
async function flush(e: Env, id: string, email: string) {
  const path = "bd_alerts?id=eq." + encode(id);
  const [entry] = await db(e, path);
  if (entry?.body && !entry.sent) {
    await send(
      e,
      email,
      "Bill-Diff | Review invoice variances",
      entry.body,
      "alert-" + id,
    );
    await db(e, path, { sent: true, body: null }, "PATCH");
  }
  return !!entry;
}
export async function receive(message: ForwardableEmailMessage, e: Env) {
  const address = message.to.toLowerCase();
  const sub = await e.INBOX.get(address);
  if (!sub || message.rawSize > 7000000 || e.OCR_ENABLED !== "yes")
    return message.setReject("Inbox unavailable or message too large");
  const t = await tenant(e, sub);
  if (!t?.active || t.plan === "pause" || t.address !== address)
    return message.setReject("Inactive inbox");
  const mail = await new PostalMime().parse(
    await new Response(
      message.raw as unknown as ReadableStream<Uint8Array>,
    ).arrayBuffer(),
  );
  const pdfs = mail.attachments.filter((a) => a.mimeType === "application/pdf");
  if (!pdfs.length || pdfs.length > 4)
    return message.setReject("Send one to four PDF attachments");
  for (const attachment of pdfs) {
    const bytes = attachment.content;
    check(
      bytes instanceof ArrayBuffer &&
        new TextDecoder().decode(bytes.slice(0, 5)) === "%PDF-",
    );
    const id = await hash(sub + ":" + (await hash(bytes)));
    if (await flush(e, id, t.email)) continue;
    let base64 = "";
    for (let i = 0; i < bytes.byteLength; i += 24576)
      base64 += btoa(
        String.fromCharCode(...new Uint8Array(bytes.slice(i, i + 24576))),
      );
    const { doc, handwritten } = await annotate(
      e,
      "data:application/pdf;base64," + base64,
      true,
    );
    for (let i = 0; i < 4; i++) {
      const fresh = await tenant(e, sub, true);
      check(fresh.active && fresh.plan !== "pause");
      if (await flush(e, id, t.email)) break;
      const { alerts, ...state } = rolling(fresh.ledger, doc);
      const notice = alerts.length
        ? [
            doc.vendor_name + " / " + doc.invoice_number,
            handwritten
              ? "Receiver verification required for possible dock edits."
              : "Verify against the source before requesting credit.",
            ...alerts.map(
              (f) =>
                (f.amber ? "Market alert" : "Billing review") +
                " · " +
                f.description +
                " · " +
                formatCents(BigInt(f.cents)) +
                "\n" +
                f.evidence,
            ),
          ].join("\n")
        : null;
      if (
        await db(e, "rpc/bd_commit", {
          sub,
          delivery: id,
          expected: fresh.version,
          ...state,
          notice,
        })
      ) {
        await flush(e, id, t.email);
        break;
      }
      check(i < 3, "Concurrent ledger change", 409);
    }
  }
}
