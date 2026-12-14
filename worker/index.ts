import { ZodError } from "zod";
import { Fail, check, type Env } from "./core";
import { provision, account } from "./billing";
import { rescue } from "./ocr";
import { receive } from "./mail";
async function read(req: Request, limit: number) {
  const reader = req.body?.getReader();
  check(reader, "Missing body", 400);
  let raw = "",
    size = 0;
  const decoder = new TextDecoder();
  while (true) {
    const { done, value } = await reader.read();
    if (done) return raw + decoder.decode();
    size += value.length;
    check(size <= limit, "Request too large", 413);
    raw += decoder.decode(value, { stream: true });
  }
}
export default {
  email: receive,
  async fetch(req: Request, e: Env) {
    const path = new URL(req.url).pathname;
    const reply = (body: unknown, status = 200) =>
      Response.json(body, {
        status,
        headers: {
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    try {
      check(req.method === "POST", "Use POST", 405);
      if (path === "/webhooks/stripe") {
        await provision(
          e,
          await read(req, 1000000),
          req.headers.get("Stripe-Signature") ?? "",
        );
        return reply({ received: true });
      }
      check(e.SITE && req.headers.get("Origin") === e.SITE);
      const ocr = path === "/api/ocr-rescue";
      const b = JSON.parse(await read(req, ocr ? 12500000 : 12000));
      return reply(
        ocr
          ? await rescue(e, b, req.headers.get("CF-Connecting-IP") ?? "")
          : await account(
              e,
              path,
              b,
              req.headers.get("Authorization")?.replace(/^Bearer /, "") ?? "",
            ),
      );
    } catch (err) {
      if (err instanceof Fail) return reply({ error: err.message }, err.status);
      if (err instanceof SyntaxError || err instanceof ZodError)
        return reply({ error: "Invalid request or invoice data" }, 400);
      return reply({ error: "Unable to complete the request" }, 503);
    }
  },
};
