// Explicit opt-in. Creates Stripe Payment Links for existing monthly prices.
import { createHash } from "node:crypto";
const { STRIPE_SECRET, SITE } = process.env;
const live = process.argv.includes("--live");
if (
  !SITE ||
  new URL(SITE).origin !== SITE ||
  !SITE.startsWith("https://") ||
  !STRIPE_SECRET?.startsWith(live ? "sk_live_" : "sk_test_")
)
  throw Error(
    "Set HTTPS SITE and the matching Stripe secret. Live mode requires --live.",
  );
async function request(path, body) {
  const id = createHash("sha256")
    .update(SITE + String(body))
    .digest("hex");
  const response = await fetch("https://api.stripe.com/v1/" + path, {
    method: body ? "POST" : "GET",
    redirect: "error",
    headers: {
      Authorization: "Bearer " + STRIPE_SECRET,
      ...(body ? { "Idempotency-Key": "bd-" + id } : {}),
    },
    body,
  });
  if (!response.ok)
    throw Error("Stripe rejected the request (" + response.status + ")");
  return response.json();
}
const plans = [
  ["PRO", 7900],
  ["PARTNER", 24900],
  ["PAUSE", 1500],
];
for (const [tier, amount] of plans) {
  const id = process.env[tier + "_PRICE"];
  if (!/^price_[A-Za-z0-9]+$/.test(id))
    throw Error("Expected " + tier + "_PRICE");
  const p = await request("prices/" + id);
  if (
    !p.active ||
    p.currency !== "usd" ||
    p.unit_amount !== amount ||
    p.recurring?.interval !== "month" ||
    p.recurring.interval_count !== 1 ||
    p.livemode !== live
  )
    throw Error("Check " + tier + " price");
}
for (const [tier] of plans.slice(0, 2)) {
  const result = await request(
    "payment_links",
    new URLSearchParams({
      "line_items[0][price]": process.env[tier + "_PRICE"],
      "line_items[0][quantity]": "1",
      "after_completion[type]": "redirect",
      "after_completion[redirect][url]":
        SITE + "/unlocked?cs_id={CHECKOUT_SESSION_ID}",
      "subscription_data[metadata][application]": "bill-diff",
    }),
  );
  console.log(
    tier + "_LINK_ID=" + result.id + "\nVITE_" + tier + "_LINK=" + result.url,
  );
}
