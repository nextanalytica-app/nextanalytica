/**
 * On a Shopify storefront (spec 2026-11-30-shopify-pixel, "The tag on the storefront"): s.js, its own small file next to
 * t.js, loaded by its own script line on Shopify only (t.js and x.js are at their size budget). It talks to the tag
 * only through the page's public `nextanalytica` API.
 *
 * - The shop's consent: Shopify's Customer Privacy API (`analyticsProcessingAllowed()`) is the shop's banner, and where
 *   Shopify asks for none it says allowed by default, which counts (the owner's choice, spec "Consent"). A yes is
 *   passed on once; a no only takes back a yes we passed; never a yes under Global Privacy Control. Until Shopify says
 *   yes the tag counts cookieless, as anywhere.
 * - The visit on the cart: the cart attribute `__na` is the tab's session id, and after consent also the device id
 *   (`<sid>.<na_id>`). Shopify carries a cart's attributes over to its order, so the hourly order pull finds the visit
 *   an order happened in, even when no script ran at checkout. Written through the storefront's own Cart API, by the tab
 *   in front only (the cart is one for every tab), only when the cart exists (Shopify's `cart` cookie) and only when the
 *   value changed: the glue never creates a cart.
 * - A logged-in customer: the tag line's `data-shopify-customer` (the theme's `{{ customer.id }}`) is identified as
 *   `shopify:<shop>:<id>`. The tag itself drops an identify without consent and repeats none.
 *
 * Reads the tag's own keys (`na_sid` in the tab, `na_id` on the device, there only after a yes), so a no, which wipes
 * them, takes the device id off the cart at the next check.
 */
type Host = { shop: string; identify(id: string): void };
type Privacy = { Shopify?: { customerPrivacy?: { analyticsProcessingAllowed?: () => unknown }; loadFeatures?: (f: { name: string; version: string }[], cb: () => void) => void };
  navigator?: { globalPrivacyControl?: boolean }; document: { addEventListener(t: string, f: () => void): void }; setInterval(f: () => void, ms: number): unknown };

/**
 * Passes Shopify's consent on: now, on Shopify's `visitorConsentCollected` and every 2 s. A theme without Shopify's
 * banner may not have loaded the API: then it is asked for (`loadFeatures`, consent-tracking-api) and read once loaded.
 * `siteSaidNo`: the website's own banner told the tag no, which Shopify's allowed by default never overrides.
 */
export function watchShopifyConsent(w: Privacy, consent: (on: boolean) => void, siteSaidNo: () => boolean = () => false): void {
  let gave = false;
  const read = () => {
    let on: boolean | undefined;
    try { const f = w.Shopify?.customerPrivacy?.analyticsProcessingAllowed; if (typeof f == "function") on = !!f(); } catch { /* says nothing */ }
    if (on && !gave && !w.navigator?.globalPrivacyControl && !siteSaidNo()) { gave = true; consent(true); }
    else if (on === false && gave) { gave = false; consent(false); }
  };
  try { if (!w.Shopify?.customerPrivacy) w.Shopify?.loadFeatures?.([{ name: "consent-tracking-api", version: "0.1" }], read); } catch { /* read() still polls */ }
  read();
  w.document.addEventListener("visitorConsentCollected", read);
  w.setInterval(read, 2000);
}

/** The cart attribute's value. */
export const naValue = (sid: string, id: string | null) => (id ? `${sid}.${id}` : sid);

export function startShopify(h: Host, w: Window & typeof globalThis = window): () => void {
  const get = (s: () => Storage, k: string) => { try { return s().getItem(k); } catch { return null; } };
  let last = "", linked = false;
  const sync = () => {
    // the cart is the browser's, one for every tab: only the tab in front writes it, so a tab left in the background
    // never puts its older visit on an order the shopper made in another tab
    if (w.document.visibilityState === "hidden") return;
    const cart = /(?:^|; )cart=([^;]*)/.exec(w.document.cookie)?.[1], sid = get(() => w.sessionStorage, "na_sid");
    // the tag's no wipes the tab's keys too, and the tag makes no new session after it: the device id comes off the cart
    if (!cart || (!sid && !linked)) return;
    const v = sid ? naValue(sid, get(() => w.localStorage, "na_id")) : "", now = `${cart}|${v}`;
    linked = v.includes(".");
    if (now === last) return;
    last = now;
    const o = { credentials: "same-origin" } as const;
    w.fetch("/cart.js", o).then((r) => r.json()).then((c: { attributes?: Record<string, unknown> }) => c?.attributes?.__na === v ? undefined
      : w.fetch("/cart/update.js", { ...o, method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ attributes: { __na: v } }) }).then(() => undefined))
      // a failed write is tried again at the next check
      .catch(() => { last = ""; });
  };
  const who = () => {
    const id = (w.document.querySelector("script[data-project]") as HTMLScriptElement | null)?.dataset?.shopifyCustomer;
    if (id && /^\d{1,20}$/.test(id)) h.identify(`shopify:${h.shop}:${id}`);
  };
  // on the 2 s check too: a yes that comes after the page loaded still links the signed-in customer (the tag repeats none)
  const view = () => { sync(); who(); };
  view();
  w.setInterval(view, 2000);
  // back in front: another tab may have changed the cart meanwhile, so check it again rather than trust `last`
  w.document.addEventListener("visibilitychange", () => { if (w.document.visibilityState !== "hidden") { last = ""; sync(); } });
  return view;
}

type Page = Window & typeof globalThis & { Shopify?: { shop?: unknown }; nextanalytica?: { consent(on: boolean): void; identify(id: string): void } };

/** s.js on a page: on a Shopify storefront only, once the tag's API is there (t.js may load after s.js; 10 s at most). */
export function startShopifyPage(w: Page, n = 0): void {
  const shop = w.Shopify?.shop;
  if (typeof shop != "string") return;
  const na = w.nextanalytica;
  if (!na) { if (n < 50) w.setTimeout(() => startShopifyPage(w, n + 1), 200); return; }
  // the website's own answer, from now on: a no from its banner stands over Shopify's allowed by default
  const tell = na.consent.bind(na);
  let siteNo = false;
  na.consent = (on: boolean) => { siteNo = !on; tell(on); };
  watchShopifyConsent(w as never, tell, () => siteNo);
  startShopify({ shop, identify: (id) => na.identify(id) }, w);
}
