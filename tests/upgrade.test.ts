import { describe, it, expect, vi, afterEach } from "vitest";
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { PDFDocument } from "pdf-lib";
import { savings } from "../web/report";
import { alertable, shield, memo, present } from "../src/diff/shield";
import { density, needsRescue } from "../src/worker/rules";
import { run, sample } from "../src/worker/audit";
import { vault } from "../src/worker/vault";
import { claims, issue, sign, webhook, type Env } from "../worker/core";
import { checkout, account, provision } from "../worker/billing";
import { rescue } from "../worker/ocr";
import { rolling } from "../worker/mail";
import edge from "../worker/index";
import type { RawInvoiceDocument as Doc } from "../src/types";
const sid = "bd_sess_" + "a".repeat(32);
const secret = "s".repeat(40);
const env = {
  SITE: "https://test.invalid",
  SIGNING_SECRET: secret,
  STRIPE_SECRET: "fixture",
  STRIPE_WEBHOOK_SECRET: secret,
  PRO_PRICE: "price_pro",
  PARTNER_PRICE: "price_partner",
  PAUSE_PRICE: "price_pause",
  PRO_LINK_ID: "plink_pro",
  PARTNER_LINK_ID: "plink_partner",
  SUPABASE_URL: "https://db.invalid",
  TURNSTILE_SECRET: "fixture",
  MISTRAL_KEY: "test",
  OCR_ENABLED: "yes",
} as Env;
const sub = {
  metadata: { application: "bill-diff" },
  id: "sub_1",
  customer: "cus_1",
  items: { data: [{ price: { id: "price_pro" }, id: "si_test", quantity: 1 }] },
  status: "active",
};
const cs = {
  currency: "usd",
  amount_total: 7900,
  id: "cs_test_abc",
  payment_status: "paid",
  mode: "subscription",
  subscription: "sub_1",
  customer: "cus_1",
  status: "complete",
  payment_link: "plink_pro",
  client_reference_id: sid,
  line_items: sub.items,
  customer_details: { email: "audit@example.invalid" },
};
const doc = (
  num: string,
  price = 100,
  description = "Kitchen rolls",
  date = "2026-01-01",
): Doc => ({
  invoice_id: num,
  invoice_number: num,
  vendor_name: "Test",
  invoice_date: date,
  vertical: "staples",
  document_type: "INVOICE",
  total_stated: price,
  lines: [
    {
      description,
      quantity: 1,
      billed_unit_price: price,
      billed_extended: price,
      line_number: 1,
      line_type: "PRODUCT",
    },
  ],
});
const pair = (price: number, desc = "Paper rolls") => [
  doc("a", 100, desc),
  doc("b", price, desc, "2026-02-02"),
];
afterEach(() => vi.unstubAllGlobals());
describe("shield", () => {
  it("enforces strict five-cent differences, deductions and line duplicates", () => {
    const d = doc("a");
    d.lines[0].billed_extended = d.total_stated = 100.05;
    expect(shield([d]).rows).toHaveLength(0);
    d.lines[0].billed_extended = d.total_stated = 100.06;
    expect(shield([d]).total).toBe(6);
    const a = doc("b");
    a.total_stated = 95;
    a.lines.push({
      ...doc("c", 5, "Off-invoice allowance").lines[0],
      line_number: 2,
    });
    expect(shield([a]).total).toBe(0);
    a.total_stated = 95.06;
    expect(shield([a]).total).toBe(6);
    const b = doc("z");
    b.total_stated = 200;
    b.lines.push({ ...b.lines[0], line_number: 2 });
    expect(shield([b]).rows[0].kind).toBe("DUPLICATE_LINE");
  });
  it("requires over 4% on staples and manual selection of market prices", () => {
    expect(shield(pair(104)).total).toBe(0);
    expect(shield(pair(104.01)).total).toBe(401);
    const a = shield(pair(110, "Fresh eggs")).rows;
    expect(a[0].amber).toBe(true);
    expect(() => memo(a, "aabbcc")).toThrow();
    expect(memo(a, "aabbcc", true)).toContain("Local Checksum OK");
  });
  it("detects smaller packs and new fees, respects quotes", () => {
    const [a, b] = pair(96, "Mozzarella");
    a.lines[0].billed_extended =
      a.total_stated =
      a.lines[0].billed_unit_price =
        96;
    a.lines[0].pack_size = "6/5 LB";
    b.lines[0].pack_size = "4/5 LB";
    expect(shield([a, b]).rows[0].kind).toBe("SHRINKFLATION");
    const fee = doc("B", 10, "Delivery", b.invoice_date);
    fee.lines[0].line_type = "FEE";
    expect(shield([a, fee]).rows[0].kind).toBe("NEW_UNAPPROVED_FEE");
    expect(
      shield([a, fee, { ...fee, document_type: "QUOTE_RATE_SHEET" }]).total,
    ).toBe(0);
  });
  it("applies credits once and carries unmatched balances", () => {
    const credit: Doc = {
      ...doc("cm", 15, "Refund", "2026-03-02"),
      document_type: "CREDIT_MEMO",
      referenced_invoice_number: "b",
    };
    const r = rolling(pair(110), credit);
    expect(r.unspent[0].remaining).toBe(500);
    expect(shield(r.documents).total).toBe(0);
  });
  it("uses 365 days and strict OR thresholds without repeat alerts", () => {
    const [a, b] = pair(110);
    b.invoice_date = "2026-10-01";
    const r = rolling([a], b);
    expect(r.alerts).toHaveLength(1);
    expect(rolling(r.documents, b).alerts).toHaveLength(0);
    expect(alertable({ ...r.alerts[0], percent: 3, cents: 1500 })).toBe(false);
    expect(alertable({ ...r.alerts[0], percent: 1, cents: 1501 })).toBe(true);
  });
});
describe("browser isolation", () => {
  it("gates density, confidence and math at exact thresholds", () => {
    expect(density(240, 2)).toBe(120);
    expect(needsRescue(82, 1, 4)).toBe(false);
    expect(needsRescue(81, 0, 4)).toBe(true);
    expect(needsRescue(95, 2, 5)).toBe(true);
  });
  it("stores locally but transmits only #2, restores, deletes, blocks packed JSON", async () => {
    const r = await run({ id: sid, action: "sample" });
    expect(r?.rows).toHaveLength(3);
    expect(r).not.toHaveProperty("total");
    expect(r?.rows[0]).toEqual({ locked: true, amber: true });
    expect(r?.rows[1]).toHaveProperty("cents", 2000);
    expect(JSON.stringify(r)).not.toMatch(/Thermal|Chicken|DEMO-0/);
    const stored = await vault(sid);
    expect(stored?.total).toBe(9200);
    expect(stored?.badges).toBe(1);
    expect(present(shield(pair(110)), "free").rows[0]).toHaveProperty("locked");
    expect(await run({ id: sid, action: "restore", token: undefined })).toEqual(
      r,
    );
    await expect(
      run({
        id: sid,
        action: "scan",
        files: [
          new File([JSON.stringify([...pair(110), doc("x")])], "many.json"),
        ],
      }),
    ).rejects.toThrow(/two invoices/);
    await run({ id: sid, action: "delete" });
    expect(await vault(sid)).toBeUndefined();
  });
  it("unlocks only after a server check and exports one page", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ plan: "partner" })),
    );
    const r = await run({ id: sid, action: "sample", token: "fixture" });
    expect(r).toHaveProperty("total", 9200);
    const pdf = await PDFDocument.load(
      await savings(shield(await sample()).rows, "Firm", "Client"),
    );
    expect(pdf.getPageCount()).toBe(1);
  });
});
describe("edge", () => {
  it("binds signed grants, owner rights and expiry", async () => {
    const token = await issue(env, sid, sub.id);
    await expect(claims(env, token, sid)).resolves.toMatchObject({
      owner: false,
    });
    await expect(claims(env, token + "0", sid)).rejects.toThrow();
    await expect(claims(env, token, sid.replace(/a/g, "b"))).rejects.toThrow();
    vi.spyOn(Date, "now").mockReturnValueOnce(Date.now() + 90000000);
    await expect(claims(env, token, sid)).rejects.toThrow();
    vi.restoreAllMocks();
  });
  it("rejects altered bodies, missing and stale webhook signatures", async () => {
    const now = Math.floor(Date.now() / 1000);
    const h = "t=" + now + ",v1=" + (await sign(secret, now + ".{}"));
    expect(await webhook(secret, "{}", h)).toEqual({});
    await expect(webhook(secret, "{ }", h)).rejects.toThrow();
    await expect(webhook(secret, "{}", "")).rejects.toThrow();
    await expect(
      webhook(secret, "{}", "t=1,v1=" + (await sign(secret, "1.{}"))),
    ).rejects.toThrow();
  });
  it("accepts paid matching checkout only", async () => {
    let session = { ...cs };
    vi.stubGlobal("fetch", async (url: string) =>
      Response.json(url.includes("checkout/") ? session : sub),
    );
    expect((await checkout(env, cs.id, sid)).plan).toBe("pro");
    for (const change of [
      { payment_status: "unpaid" },
      { payment_link: "bad" },
      { client_reference_id: "bad" },
      { status: "open" },
    ]) {
      session = { ...cs, ...change };
      await expect(checkout(env, cs.id, sid)).rejects.toThrow();
    }
  });
  it("requires owner rights for portal and asks Stripe to confirm a pause", async () => {
    const f = vi.fn(async (url: string) =>
      Response.json(
        url.includes("supabase") || url.includes("db.invalid")
          ? [{ customer: sub.customer, plan: "pro", paid: 7900, flagged: 8600 }]
          : url.includes("billing_portal")
            ? { url: "https://billing.stripe.com/test" }
            : sub,
      ),
    );
    vi.stubGlobal("fetch", f);
    const req = { local_session_id: sid };
    await expect(
      account(env, "/api/billing-portal", req, await issue(env, sid, sub.id)),
    ).rejects.toThrow();
    const owner = await issue(env, sid, sub.id, true);
    expect(
      await account(env, "/api/billing-portal", req, owner),
    ).toHaveProperty("paid", 7900);
    await account(
      env,
      "/api/billing-portal",
      { ...req, action: "pause" },
      owner,
    );
    expect(String((f.mock.calls.at(-1) as any)[1].body)).toContain(
      "price_pause",
    );
  });
  it("provisions only signed events, then disables the alias on failure or deletion", async () => {
    const kv = { put: vi.fn(), delete: vi.fn() };
    const api = vi.fn(async (url: string, init: RequestInit) => {
      if (url.includes("/subscriptions/")) return Response.json(sub);
      if (url.includes("bd_event"))
        return Response.json({
          active: JSON.parse(init.body as string).enabled,
          address: "alias",
          email: "a@example.com",
          subscription: "sub_1",
        });
      return Response.json([]);
    });
    vi.stubGlobal("fetch", api);
    for (const type of [
      "checkout.session.completed",
      "invoice.payment_failed",
      "customer.subscription.deleted",
    ]) {
      const now = Math.floor(Date.now() / 1000);
      const raw = JSON.stringify({
        created: now,
        type,
        id: type,
        data: { object: type.includes("deleted") ? { ...cs, id: sub.id } : cs },
      });
      await provision(
        { ...env, INBOX: kv as any },
        raw,
        "t=" + now + ",v1=" + (await sign(secret, now + "." + raw)),
      );
    }
    expect(kv.put).toHaveBeenCalledTimes(1);
    expect(kv.delete).toHaveBeenCalledTimes(2);
    expect(
      api.mock.calls.filter(([u]) => u.includes("resend.com")),
    ).toHaveLength(1);
  });
  it("requires consent, server-side Turnstile and atomic quota before OCR", async () => {
    const f = vi.fn(async (url: string) =>
      Response.json(
        url.includes("siteverify")
          ? { success: true, hostname: "test.invalid", action: "ocr_rescue" }
          : false,
      ),
    );
    vi.stubGlobal("fetch", f);
    const data = {
      images: ["data:image/jpeg;base64,/9j/AA=="],
      challenge: "t",
      fingerprint: "a".repeat(32),
    };
    await expect(rescue(env, data, "127.0.0.1")).rejects.toThrow();
    expect(f).not.toHaveBeenCalled();
    await expect(
      rescue(env, { ...data, consent: true }, "127.0.0.1"),
    ).rejects.toThrow(/allowance/);
    expect(f).toHaveBeenCalledTimes(2);
    expect(
      (
        await edge.fetch(
          new Request("https://test.invalid/api/verify-unlock", {
            method: "POST",
          }),
          env,
        )
      ).status,
    ).toBe(403);
  });
});
it("executes the migration in Postgres, enforcing quotas, RLS, replay and credit ledger locks", async () => {
  const pg = new PGlite();
  try {
    await pg.exec(
      "create role anon; create role authenticated; create role service_role bypassrls;",
    );
    await pg.exec(readFileSync("supabase/migrations/001_init.sql", "utf8"));
    const query = async (sql: string) =>
      (await pg.query<any>("select " + sql + " as result")).rows[0].result;
    expect(await query("bd_reserve('device',4)")).toBe(true);
    expect(await query("bd_reserve('device',1)")).toBe(false);
    expect(await query("bd_reserve('phone',4,'network')")).toBe(true);
    expect(await query("bd_reserve('other',1,'network')")).toBe(false);
    expect(await query("bd_reserve('other',4,'next')")).toBe(true);
    const event =
      "bd_event('one','sub','cust','email','alias','pro',true,1,7900)";
    await query(event);
    expect((await query(event)).paid).toBe(7900);
    expect(
      await query("bd_commit('sub',0,'delivery','[]','[]',1200,null)"),
    ).toBe(true);
    expect(
      await query("bd_commit('sub',0,'delivery2','[]','[]',1200,null)"),
    ).toBe(false);
    await pg.exec(
      "insert into bd_links(digest,subscription,expires) values('token','sub',now()+interval '1 day')",
    );
    expect(await query("bd_redeem('token')")).toBe("sub");
    expect(await query("bd_redeem('token')")).toBeNull();
    await pg.exec("set role anon");
    await expect(pg.query("select * from bd_tenants")).rejects.toThrow();
  } finally {
    await pg.close();
  }
}, 30000);

import { readDistributor } from "../src/worker/distributor";
import { publicPair } from "../src/worker/examples";
import { receive } from "../worker/mail";
it("keeps the public record separate from simulated charges and parses distributor column order", () => {
  expect(shield(publicPair).total).toBe(0);
  const invoice = readDistributor(
    "SYSCO\nDELV. DATE CUSTOMER INVOICE NUMBER\n7/26/24 000000 111111111\nLOC QTY PACK SIZE ITEM CODE EXTENDED PRICE\nF 4 CS 2 5 LB Breaded chicken tenders 0000000 56.69 226.76",
    "example.pdf",
  );
  expect(invoice?.lines[0]).toMatchObject({
    quantity: 4,
    billed_unit_price: 56.69,
    billed_extended: 226.76,
    pack_size: "2/5 LB",
  });
});
it("routes a MIME PDF through OCR, ledger commit and a single threshold alert", async () => {
  const raw = [
    "From: source@example.invalid",
    "To: alias",
    "Subject: Invoice",
    "MIME-Version: 1.0",
    "Content-Type: multipart/mixed; boundary=abc",
    "",
    "--abc",
    "Content-Type: application/pdf",
    'Content-Disposition: attachment; filename="invoice.pdf"',
    "Content-Transfer-Encoding: base64",
    "",
    btoa("%PDF-1.4\nSample"),
    "--abc--",
    "",
  ].join("\r\n");
  const [a, b] = pair(110);
  const data = {
    ...b,
    currency: "USD",
    handwritten: false,
    referenced_invoice_number: null,
    lines: [
      {
        ...b.lines[0],
        vendor_sku: null,
        actual_weight: null,
        pack_size: null,
        page_number: 1,
        uom: "EA",
      },
    ],
  };
  let stored: any,
    alerts = 0,
    ocr = 0;
  const mock = vi.fn(async (url: string, init: RequestInit) => {
    if (url.includes("bd_tenants"))
      return Response.json([
        {
          email: "owner@example.invalid",
          address: "alias",
          plan: "pro",
          active: true,
          version: 0,
          ledger: [a],
        },
      ]);
    if (url.includes("bd_alerts")) {
      if (init.method === "PATCH") stored.sent = true;
      return Response.json(stored ? [stored] : []);
    }
    if (url.includes("/v1/ocr")) {
      ocr++;
      return Response.json({ document_annotation: JSON.stringify(data) });
    }
    if (url.includes("bd_commit")) {
      stored = { body: JSON.parse(init.body as string).notice };
      return Response.json(true);
    }
    if (url.includes("resend.com")) alerts++;
    return Response.json({});
  });
  vi.stubGlobal("fetch", mock);
  for (let i = 0; i < 2; i++)
    await receive(
      { to: "alias", rawSize: raw.length, raw: new Response(raw).body } as any,
      { ...env, INBOX: { get: async () => sub.id } as any },
    );
  expect(ocr).toBe(1);
  expect(alerts).toBe(1);
});
