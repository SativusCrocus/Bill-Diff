import type { KVNamespace } from "@cloudflare/workers-types";
import { z } from "zod";
export interface Env {
  INBOX: KVNamespace;
  SITE: string;
  SUPABASE_URL: string;
  SUPABASE_SERVICE_KEY: string;
  STRIPE_SECRET: string;
  STRIPE_WEBHOOK_SECRET: string;
  PRO_PRICE: string;
  PARTNER_PRICE: string;
  PAUSE_PRICE: string;
  PRO_LINK_ID: string;
  PARTNER_LINK_ID: string;
  SIGNING_SECRET: string;
  RESEND_KEY: string;
  FROM: string;
  TURNSTILE_SECRET: string;
  MISTRAL_KEY: string;
  OCR_ENABLED: string;
}
export class Fail extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export function check(
  ok: unknown,
  msg = "Access denied",
  status = 403,
): asserts ok {
  if (!ok) throw new Fail(status, msg);
}
export const session = z.string().regex(/^bd_sess_[a-f0-9]{32}$/);
export const encode = encodeURIComponent;
const bytes = (s: string) => new TextEncoder().encode(s);
const hex = (b: ArrayBuffer) =>
  Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join(
    "",
  );
export async function hash(s: string | ArrayBuffer) {
  return hex(
    await crypto.subtle.digest("SHA-256", typeof s === "string" ? bytes(s) : s),
  );
}
async function key(secret: string) {
  check(secret?.length >= 24, "Configuration missing", 503);
  return crypto.subtle.importKey(
    "raw",
    bytes(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}
export async function sign(secret: string, s: string) {
  return hex(await crypto.subtle.sign("HMAC", await key(secret), bytes(s)));
}
async function verify(secret: string, s: string, mac: string) {
  if (!/^[a-f0-9]{64}$/.test(mac)) return false;
  return crypto.subtle.verify(
    "HMAC",
    await key(secret),
    Uint8Array.from(mac.match(/../g)!, (x) => parseInt(x, 16)),
    bytes(s),
  );
}
export async function webhook(secret: string, body: string, header: string) {
  const entries = header.split(",").map((p) => p.trim().split("="));
  const t = entries.find((x) => x[0] === "t")?.[1];
  check(
    t && Math.abs(Date.now() / 1000 - Number(t)) <= 300,
    "Invalid signature",
    400,
  );
  for (const [k, v] of entries)
    if (k === "v1" && (await verify(secret, t + "." + body, v)))
      return JSON.parse(body);
  throw new Fail(400, "Invalid signature");
}
export async function issue(e: Env, sid: string, sub: string, owner = false) {
  const token = btoa(
    JSON.stringify({ sid, sub, owner, exp: Date.now() + 86400000 }),
  );
  return token + "." + (await sign(e.SIGNING_SECRET, token));
}
export async function claims(
  e: Env,
  token: string,
  sid: string,
  renew = false,
) {
  const [data, mac, extra] = token.split(".");
  check(
    !extra && mac && (await verify(e.SIGNING_SECRET, data, mac)),
    "Sign in again",
    401,
  );
  const c = JSON.parse(atob(data));
  check(
    c.sid === session.parse(sid) &&
      c.exp + (renew ? 90 * 86400000 : 0) > Date.now(),
    "Sign in again",
    401,
  );
  return c as { sub: string; owner: boolean };
}
export async function api(url: string, init: RequestInit = {}) {
  const res = await fetch(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) throw new Fail(502, "Service unavailable. Retry later.");
  return res.status === 204 ? null : (res.json() as Promise<any>);
}
export function db(
  e: Env,
  path: string,
  data?: unknown,
  method = data ? "POST" : "GET",
) {
  return api(e.SUPABASE_URL + "/rest/v1/" + path, {
    method,
    headers: {
      apikey: e.SUPABASE_SERVICE_KEY,
      Authorization: "Bearer " + e.SUPABASE_SERVICE_KEY,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: data ? JSON.stringify(data) : undefined,
  });
}
export async function tenant(e: Env, sub: string, ledger = false) {
  const fields = ledger
    ? "*"
    : "subscription,customer,email,address,plan,active,paid,flagged";
  return (
    await db(
      e,
      "bd_tenants?subscription=eq." + encode(sub) + "&select=" + fields,
    )
  )[0];
}
export async function send(
  e: Env,
  to: string,
  subject: string,
  text: string,
  id: string,
) {
  return api("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + e.RESEND_KEY,
      "Idempotency-Key": id,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ from: e.FROM, to: [to], subject, text }),
  });
}
