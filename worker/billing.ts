import {
  check,
  api,
  db,
  tenant,
  issue,
  claims,
  session,
  sign,
  hash,
  send,
  webhook,
  encode,
  type Env,
} from "./core";
import { z } from "zod";
function stripe(e: Env, path: string, params?: Record<string, string>) {
  check(e.STRIPE_SECRET, "Billing unavailable", 503);
  return api("https://api.stripe.com/v1/" + path, {
    method: params ? "POST" : "GET",
    headers: {
      Authorization: "Bearer " + e.STRIPE_SECRET,
      "Stripe-Version": "2025-03-31.basil",
    },
    body: params ? new URLSearchParams(params) : undefined,
  });
}
function tier(e: Env, price: string) {
  check(
    price &&
      e.PRO_PRICE &&
      e.PARTNER_PRICE &&
      e.PAUSE_PRICE &&
      new Set([e.PRO_PRICE, e.PARTNER_PRICE, e.PAUSE_PRICE]).size === 3,
  );
  if (price === e.PRO_PRICE) return "pro";
  if (price === e.PARTNER_PRICE) return "partner";
  check(price === e.PAUSE_PRICE);
  return "pause";
}
async function subscription(e: Env, id: string) {
  check(/^sub_[a-zA-Z0-9]+$/.test(id));
  const s = await stripe(e, "subscriptions/" + id);
  check(
    s.id === id && s.items.data.length === 1 && s.items.data[0].quantity === 1,
  );
  return { ...s, plan: tier(e, s.items.data[0].price.id) };
}
export async function checkout(e: Env, id: string, sid: string) {
  check(/^cs_(live|test)_[a-zA-Z0-9]+$/.test(id), "Invalid Checkout ID", 400);
  const c = await stripe(e, "checkout/sessions/" + id + "?expand[]=line_items");
  check(
    c.id === id &&
      c.mode === "subscription" &&
      c.status === "complete" &&
      c.payment_status === "paid" &&
      c.client_reference_id === session.parse(sid) &&
      c.line_items.data.length === 1,
  );
  const plan = tier(e, c.line_items.data[0].price.id);
  check(
    c.currency === "usd" &&
      c.amount_total > 0 &&
      c.line_items.data[0].quantity === 1,
  );
  check(
    plan !== "pause" &&
      c.payment_link &&
      c.payment_link === (plan === "pro" ? e.PRO_LINK_ID : e.PARTNER_LINK_ID),
  );
  const s = await subscription(e, c.subscription);
  check(s.customer === c.customer && s.status === "active" && s.plan === plan);
  return { token: await issue(e, sid, s.id), plan };
}
export async function access(e: Env, token: string, sid: string) {
  const c = await claims(e, token, sid);
  const s = await subscription(e, c.sub);
  const current = await tenant(e, c.sub);
  check(
    s.status === "active" && (!current || current.active),
    "Subscription inactive",
    401,
  );
  return { s, owner: c.owner };
}
async function portal(e: Env, customer: string, s: any, pause: boolean) {
  const params: Record<string, string> = { customer, return_url: e.SITE };
  if (pause) {
    check(s.plan !== "pause");
    params["flow_data[type]"] = "subscription_update_confirm";
    params["flow_data[subscription_update_confirm][subscription]"] = s.id;
    params["flow_data[subscription_update_confirm][items][0][id]"] =
      s.items.data[0].id;
    params["flow_data[subscription_update_confirm][items][0][price]"] =
      e.PAUSE_PRICE;
    params["flow_data[subscription_update_confirm][items][0][quantity]"] = "1";
  }
  return { url: (await stripe(e, "billing_portal/sessions", params)).url };
}
async function welcome(e: Env, t: any, eventId: string) {
  const code = await sign(e.SIGNING_SECRET, "welcome:" + eventId);
  const digest = await hash(code);
  const link = e.SITE + "/#magic=" + code;
  const prior = await db(e, "bd_links?digest=eq." + digest);
  if (!prior.length)
    await db(e, "bd_links", {
      digest,
      subscription: t.subscription,
      expires: new Date(Date.now() + 86400000).toISOString(),
    });
  await send(
    e,
    t.email,
    "Your Bill-Diff inbox",
    [
      "Open your account within 24 hours: " + link,
      "Your forwarding inbox: " + t.address,
      "Forward only authorised distributor PDFs. Forwarded documents use cloud OCR and the rolling ledger.",
      "Gmail — Verify your forwarding address, then filter trusted distributor senders with has:attachment filename:pdf and forward matches.",
      "Outlook — Create a rule for trusted distributor senders with attachments and forward matching invoices to the address above.",
    ].join("\n\n"),
    "welcome-" + eventId,
  );
}
export async function provision(e: Env, raw: string, h: string) {
  const event = await webhook(e.STRIPE_WEBHOOK_SECRET, raw, h);
  const type = event.type as string;
  if (
    ![
      "checkout.session.completed",
      "checkout.session.async_payment_succeeded",
      "customer.subscription.deleted",
      "customer.subscription.updated",
      "invoice.payment_failed",
      "invoice.paid",
    ].includes(type)
  )
    return;
  const o = event.data.object,
    checkoutEvent = type.startsWith("checkout.");
  if (
    checkoutEvent &&
    (o.mode !== "subscription" ||
      o.payment_status !== "paid" ||
      ![e.PRO_LINK_ID, e.PARTNER_LINK_ID].includes(o.payment_link))
  )
    return;
  const sub = type.startsWith("customer.")
    ? o.id
    : (o.subscription ?? o.parent?.subscription_details?.subscription);
  if (!sub) return;
  if (!checkoutEvent && !(await tenant(e, sub))) {
    const checkSub = await stripe(e, "subscriptions/" + encode(sub));
    if (checkSub.metadata?.application !== "bill-diff") return;
  }
  const s = await subscription(e, sub);
  check(s.customer === o.customer);
  const previous = await tenant(e, sub);
  const email = z
    .email()
    .parse(
      previous?.email ??
        o.customer_details?.email ??
        o.customer_email ??
        (await stripe(e, "customers/" + encode(s.customer))).email,
    );
  const slug =
    "team-" +
    (await sign(e.SIGNING_SECRET, "tenant:" + s.customer)).slice(0, 10);
  const inbox =
    slug +
    "-" +
    (await sign(e.SIGNING_SECRET, "inbox:" + sub)).slice(0, 4) +
    "@bills.billdiff.com";
  const enabled =
    s.status === "active" &&
    !["invoice.payment_failed", "customer.subscription.deleted"].includes(type);
  const t = await db(e, "rpc/bd_event", {
    eid: event.id,
    sub,
    cust: s.customer,
    recipient: email,
    inbox,
    tier: s.plan,
    enabled,
    ts: event.created,
    payment:
      type === "invoice.paid" && o.currency === "usd" ? o.amount_paid : 0,
  });
  if (!t.active || t.plan === "pause") await e.INBOX.delete(t.address);
  else {
    await e.INBOX.put(t.address, sub);
    if (checkoutEvent) await welcome(e, t, event.id);
  }
}
export async function account(e: Env, path: string, b: any, token: string) {
  const sid = session.parse(b.local_session_id);
  if (path === "/api/verify-unlock") return checkout(e, b.cs_id, sid);
  if (path === "/api/magic") {
    const sub = await db(e, "rpc/bd_redeem", {
      code: await hash(
        z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .parse(b.code),
      ),
    });
    check(sub, "Link expired or already used", 401);
    return { token: await issue(e, sid, sub, true) };
  }
  if (path === "/api/access")
    return { plan: (await access(e, token, sid)).s.plan };
  const c = await claims(e, token, sid, path === "/api/account-link");
  const t = await tenant(e, c.sub);
  check(t, "Account provisioning is in progress", 409);
  if (path === "/api/account-link") {
    const bucket = Math.floor(Date.now() / 900000);
    await welcome(e, t, "renew-" + c.sub + "-" + bucket);
    return { sent: true };
  }
  check(path === "/api/billing-portal", "Unknown route", 404);
  check(
    c.owner,
    "Use the private account link sent to the billing email.",
    401,
  );
  if (!b.action) return { flagged: t.flagged, paid: t.paid, plan: t.plan };
  check(["manage", "pause"].includes(b.action));
  return portal(
    e,
    t.customer,
    await subscription(e, c.sub),
    b.action === "pause",
  );
}
