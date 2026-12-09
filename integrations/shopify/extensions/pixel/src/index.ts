/**
 * nextanalytica's checkout pixel (plan 2026-11-30-shopify-pixel-2): the checkout's steps and the purchase, on the visit
 * the tag recorded, sent to the edge in the tag's own format (batch.ts). Shopify runs it only with analytics consent
 * where its banner asks for one (shopify.extension.toml). The project key comes from the app's link (settings).
 */
import { register } from "@shopify/web-pixels-extension";
import { checkoutBatch, parseNa, type Na, type PixelEvent } from "./batch";

const EVENTS = ["checkout_started", "checkout_contact_info_submitted", "checkout_shipping_info_submitted", "payment_info_submitted", "checkout_completed", "product_added_to_cart"];

register(({ analytics, browser, init, settings, customerPrivacy }) => {
  const key = String((settings as { projectKey?: string }).projectKey ?? "");
  const shop = String((init as { data?: { shop?: { myshopifyDomain?: string } } }).data?.shop?.myshopifyDomain ?? "");
  if (!/^na_[A-Za-z0-9_-]{4,64}$/.test(key) || !/\.myshopify\.com$/.test(shop)) return;
  let allowed = (init as { customerPrivacy?: { analyticsProcessingAllowed?: boolean } }).customerPrivacy?.analyticsProcessingAllowed !== false;
  try { customerPrivacy.subscribe("visitorConsentCollected", (e: { customerPrivacy?: { analyticsProcessingAllowed?: boolean } }) => { allowed = e.customerPrivacy?.analyticsProcessingAllowed !== false; }); } catch { /* an older runtime */ }
  // the cart's __na, else the tag's own keys (checkout runs on the shop's domain, so they're there)
  const visit = async (attrs: { key: string; value?: string | null }[] | undefined): Promise<Na | null> => {
    const fromCart = parseNa(attrs?.find(a => a.key === "__na")?.value);
    if (fromCart) return fromCart;
    try {
      const sid = await browser.sessionStorage.getItem("na_sid"), id = allowed ? await browser.localStorage.getItem("na_id") : null;
      return parseNa(sid ? (id ? `${sid}.${id}` : sid) : null);
    } catch { return null; }
  };
  const send = async (event: PixelEvent) => {
    const b = checkoutBatch(event, { key, shop, na: await visit(event.data?.checkout?.attributes), analytics: allowed, now: Date.now() });
    if (b) try { await fetch("https://t.nextanalytica.app/e", { method: "POST", keepalive: true, body: JSON.stringify(b) }); } catch { /* the pull still has the order */ }
  };
  for (const name of EVENTS) analytics.subscribe(name, (e: unknown) => { void send({ ...(e as PixelEvent), name }); });
});
