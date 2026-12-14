import type { Command } from "../src/worker/audit";
import type { Audit, Finding, Plan } from "../src/diff/shield";
import { limit } from "../src/worker/rules";
export type Receipt = Partial<Omit<Audit, "rows">> & {
  plan: Plan;
  rows: (Finding | { locked: true; amber: boolean })[];
};
function identifier(name: string, prefix = "") {
  const value =
    localStorage.getItem(name) ??
    prefix + crypto.randomUUID().replaceAll("-", "");
  localStorage.setItem(name, value);
  return value;
}
export const sid = identifier("bd.sid", "bd_sess_");
const worker = new Worker(new URL("../src/worker/entry.ts", import.meta.url), {
  type: "module",
});
export async function post(path: string, data: object = {}) {
  const response = await fetch("/api/" + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + (localStorage.getItem("bd.token") ?? ""),
    },
    body: JSON.stringify({ ...data, local_session_id: sid }),
  });
  if (!response.headers.get("content-type")?.includes("application/json"))
    throw Error("This service requires the configured edge API.");
  const body = await response.json();
  if (!response.ok) throw Error(body.error || "Try again later.");
  return body;
}
export async function redeem() {
  const cs_id = new URLSearchParams(location.search).get("cs_id");
  const code = new URLSearchParams(location.hash.slice(1)).get("magic");
  if (!cs_id && !code) return;
  history.replaceState(null, "", "/");
  const result = code
    ? await post("magic", { code })
    : await post("verify-unlock", { cs_id });
  localStorage.setItem("bd.token", result.token);
}
export function link(partner: boolean) {
  const base = partner
    ? import.meta.env.VITE_PARTNER_LINK
    : import.meta.env.VITE_PRO_LINK;
  if (!base || !base.startsWith("https://buy.stripe.com/")) return;
  const url = new URL(base);
  url.searchParams.set("client_reference_id", sid);
  return url.href;
}
export function audit(
  action: Command["action"],
  files: File[] = [],
  pdfs: Command["pdfs"] = [],
) {
  return new Promise<Receipt | null>((resolve, reject) => {
    worker.onmessage = ({ data }) =>
      data.error ? reject(Error(data.error)) : resolve(data.receipt);
    worker.onerror = () =>
      reject(Error("Browser worker unavailable. Reload to try again."));
    worker.postMessage({
      action,
      files,
      pdfs,
      id: sid,
      token: localStorage.getItem("bd.token"),
    });
  });
}
export async function scan(
  files: File[],
  status: (s: string) => void,
  consent: (n: number) => Promise<string>,
) {
  if (!files.length) throw Error("Choose invoices first.");
  const paid =
    files.length > 2 &&
    localStorage.getItem("bd.token") &&
    ["partner", "pro"].includes((await post("access")).plan);
  limit(files.length, !!paid);
  if (
    files.some((f) => f.size > 15000000 || !/\.(pdf|csv|json)$/i.test(f.name))
  )
    throw Error("Choose PDF, CSV or JSON files up to 15 MB each.");
  const pdfs = [],
    structured = [];
  for (const f of files) {
    if (!/\.pdf$/i.test(f.name)) {
      structured.push(f);
      continue;
    }
    const { readPDF } = await import("../src/worker/pdf");
    pdfs.push(await readPDF(f, status, consent, identifier("bd.device")));
  }
  return audit("scan", structured, pdfs);
}
export function challenge(container: HTMLDivElement) {
  return new Promise<string>((resolve, reject) => {
    const key = import.meta.env.VITE_TURNSTILE_SITE_KEY;
    const fail = () =>
      reject(Error("Turnstile unavailable. No invoice was uploaded."));
    if (!key) return fail();
    const load = () => {
      const w = window as any;
      w.turnstile.render(container, {
        sitekey: key,
        action: "ocr_rescue",
        callback: resolve,
        "error-callback": fail,
        "expired-callback": fail,
      });
    };
    if ((window as any).turnstile) return load();
    const script = document.createElement("script");
    script.src =
      "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.onload = load;
    script.onerror = fail;
    document.head.append(script);
  });
}
