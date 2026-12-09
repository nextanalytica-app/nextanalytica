import { describe, expect, it } from "vitest";
import { naValue, startShopify, startShopifyPage, watchShopifyConsent } from "../src/shopify";

/** A storefront: Shopify's cart cookie, the tag's keys, the cart's attributes, and every POST the glue makes. */
function store(o: { cookie?: string; sid?: string; customer?: string; attrs?: Record<string, string>; hidden?: boolean } = {}) {
  const session = new Map<string, string>(o.sid === undefined ? [["na_sid", "s1"]] : o.sid ? [["na_sid", o.sid]] : []);
  const local = new Map<string, string>();
  const st = (m: Map<string, string>) => ({ getItem: (k: string) => m.get(k) ?? null });
  const posts: { url: string; body: unknown }[] = [], gets: string[] = [];
  let attrs = { ...(o.attrs ?? {}) }, tick: (() => void) | undefined;
  const shown: (() => void)[] = [];
  const doc = { cookie: o.cookie ?? "cart=c1; _other=1", visibilityState: o.hidden ? "hidden" : "visible",
    addEventListener: (t: string, f: () => void) => { if (t === "visibilitychange") shown.push(f); },
    querySelector: (s: string) => (s === "script[data-project]" && o.customer !== undefined ? { dataset: { shopifyCustomer: o.customer } } : null) };
  /** The tab goes to the background, or comes to the front again (the browser's visibilitychange). */
  const show = (visible: boolean) => { doc.visibilityState = visible ? "visible" : "hidden"; for (const f of shown) f(); };
  const w = {
    document: doc, sessionStorage: st(session), localStorage: st(local),
    setInterval: (f: () => void) => { tick = f; return 1; },
    fetch: async (url: string, init?: { method?: string; body?: string }) => {
      if (init?.method === "POST") { const body = JSON.parse(init.body!); posts.push({ url, body }); attrs = { ...attrs, ...body.attributes }; return { json: async () => ({}) }; }
      gets.push(url);
      return { json: async () => ({ token: "c", attributes: attrs }) };
    },
  };
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { w: w as never, posts, gets, local, session, doc, show, attrs: () => attrs, setAttrs: (a: Record<string, string>) => { attrs = a; }, tick: () => tick?.(), settle };
}

describe("Shopify: the visit on the cart", () => {
  it("is the session id, and the device id too only after consent", () => {
    expect(naValue("s1", null)).toBe("s1");
    expect(naValue("s1", "v1")).toBe("s1.v1");
  });

  it("writes the session onto the cart once, and the device id only after consent", async () => {
    const f = store();
    const view = startShopify({ shop: "a.myshopify.com", identify: () => undefined }, f.w);
    await f.settle();
    expect(f.posts).toEqual([{ url: "/cart/update.js", body: { attributes: { __na: "s1" } } }]);
    view(); await f.settle();
    expect(f.posts).toHaveLength(1);
    f.local.set("na_id", "v1"); view(); await f.settle();
    expect(f.posts.at(-1)!.body).toEqual({ attributes: { __na: "s1.v1" } });
    f.local.delete("na_id"); view(); await f.settle(); // a no after the yes
    expect(f.posts.at(-1)!.body).toEqual({ attributes: { __na: "s1" } });
  });

  it("a no after a yes, as the tag really wipes (the tab's keys too), takes the device id off the cart", async () => {
    const f = store();
    const view = startShopify({ shop: "a.myshopify.com", identify: () => undefined }, f.w);
    f.local.set("na_id", "v1"); view(); await f.settle();
    expect(f.posts.at(-1)!.body).toEqual({ attributes: { __na: "s1.v1" } });
    f.local.delete("na_id"); f.session.delete("na_sid"); // core.ts wipe(): every na_ key, in the tab and on the device
    f.tick(); await f.settle();
    expect(f.posts.at(-1)!.body).toEqual({ attributes: { __na: "" } });
    f.tick(); await f.settle();
    expect(f.posts).toHaveLength(3);
  });

  it("identifies the logged-in customer again on the 2 s check, so a yes that comes later still links them", () => {
    const ids: string[] = [];
    const f = store({ customer: "77" });
    startShopify({ shop: "a.myshopify.com", identify: (id) => ids.push(id) }, f.w);
    f.tick();
    expect(ids).toEqual(["shopify:a.myshopify.com:77", "shopify:a.myshopify.com:77"]);
  });

  it("makes no request and no cart without Shopify's cart cookie, or before the tag has a session", async () => {
    for (const f of [store({ cookie: "_other=1" }), store({ sid: "" })]) {
      startShopify({ shop: "a.myshopify.com", identify: () => undefined }, f.w);
      f.tick(); await f.settle();
      expect(f.gets).toEqual([]);
      expect(f.posts).toEqual([]);
    }
  });

  it("skips the write when the cart already has the value (another tab wrote it)", async () => {
    const f = store({ attrs: { __na: "s1" } });
    startShopify({ shop: "a.myshopify.com", identify: () => undefined }, f.w);
    await f.settle();
    expect(f.gets).toEqual(["/cart.js"]);
    expect(f.posts).toEqual([]);
  });

  it("a tab in the background never writes the cart, even when the cart changes (the shopper is in another tab)", async () => {
    const f = store({ hidden: true });
    startShopify({ shop: "a.myshopify.com", identify: () => undefined }, f.w);
    f.doc.cookie = "cart=c2"; f.setAttrs({ __na: "s2" }); // the tab in front made a new cart and put its visit on it
    f.tick(); await f.settle();
    expect(f.gets).toEqual([]);
    expect(f.posts).toEqual([]);
    expect(f.attrs()).toEqual({ __na: "s2" });
  });

  it("a tab that comes to the front again puts its own visit back on the cart another tab changed", async () => {
    const f = store();
    startShopify({ shop: "a.myshopify.com", identify: () => undefined }, f.w);
    await f.settle();
    f.show(false);
    f.setAttrs({ __na: "s2" }); // meanwhile the shopper was in another tab
    f.show(true); await f.settle();
    expect(f.attrs()).toEqual({ __na: "s1" });
    expect(f.posts).toHaveLength(2);
  });

  it("a new cart (the cookie changes) gets the value again", async () => {
    const f = store();
    startShopify({ shop: "a.myshopify.com", identify: () => undefined }, f.w);
    await f.settle();
    f.doc.cookie = "cart=c2"; f.setAttrs({});
    f.tick(); await f.settle();
    expect(f.posts).toHaveLength(2);
    f.tick(); await f.settle();
    expect(f.posts).toHaveLength(2);
  });

  it("identifies a logged-in customer from the tag line's data-shopify-customer, and nobody else", () => {
    const ids: string[] = [];
    startShopify({ shop: "a.myshopify.com", identify: (id) => ids.push(id) }, store({ customer: "77" }).w);
    expect(ids).toEqual(["shopify:a.myshopify.com:77"]);
    for (const customer of ["", "{{ customer.id }}", "77x"]) startShopify({ shop: "a.myshopify.com", identify: (id) => ids.push(id) }, store({ customer }).w);
    startShopify({ shop: "a.myshopify.com", identify: (id) => ids.push(id) }, store().w);
    expect(ids).toHaveLength(1);
  });
});

describe("Shopify: the shop's consent", () => {
  /** A storefront whose Customer Privacy API says `allowed`, with Shopify's consent event and a 2 s check. */
  function privacy(allowed: boolean | undefined, gpc = false) {
    const on: Record<string, () => void> = {};
    let tick: (() => void) | undefined;
    const api = { analyticsProcessingAllowed: () => allowed };
    const w = { Shopify: allowed === undefined ? {} : { customerPrivacy: api }, navigator: { globalPrivacyControl: gpc },
      document: { addEventListener: (t: string, f: () => void) => { on[t] = f; } }, setInterval: (f: () => void) => { tick = f; return 1; } };
    return { w: w as never, set: (v: boolean) => { allowed = v; }, fire: () => on.visitorConsentCollected?.(), tick: () => tick?.() };
  }

  it("a yes (or Shopify's allowed by default) is consent; a no only takes back our yes", () => {
    const said: boolean[] = [];
    const p = privacy(false);
    watchShopifyConsent(p.w, (on) => said.push(on));
    expect(said).toEqual([]); // not answered yet in a consent region: cookieless counting goes on
    p.set(true); p.fire();
    expect(said).toEqual([true]);
    p.tick();
    expect(said).toEqual([true]); // said once
    p.set(false); p.tick();
    expect(said).toEqual([true, false]);
  });

  it("never grants under Global Privacy Control, and says nothing without Shopify's API", () => {
    const said: boolean[] = [];
    watchShopifyConsent(privacy(true, true).w, (on) => said.push(on));
    const p = privacy(undefined);
    watchShopifyConsent(p.w, (on) => said.push(on));
    p.tick();
    expect(said).toEqual([]);
  });

  it("asks Shopify to load its Customer Privacy API when the theme didn't, then reads it", () => {
    const said: boolean[] = [];
    let loaded: (() => void) | undefined;
    const shopify: Record<string, unknown> = { loadFeatures: (f: { name: string; version: string }[], cb: () => void) => {
      expect(f).toEqual([{ name: "consent-tracking-api", version: "0.1" }]); loaded = cb; } };
    const w = { Shopify: shopify, navigator: {}, document: { addEventListener: () => undefined }, setInterval: () => 1 };
    watchShopifyConsent(w as never, (on) => said.push(on));
    expect(said).toEqual([]);
    shopify.customerPrivacy = { analyticsProcessingAllowed: () => true };
    loaded!();
    expect(said).toEqual([true]);
  });

  it("an API that throws says nothing", () => {
    const said: boolean[] = [];
    const w = { Shopify: { customerPrivacy: { analyticsProcessingAllowed: () => { throw new Error("x"); } } }, navigator: {},
      document: { addEventListener: () => undefined }, setInterval: () => 1 };
    watchShopifyConsent(w as never, (on) => said.push(on));
    expect(said).toEqual([]);
  });
});

describe("Shopify: s.js on a page", () => {
  it("waits for the tag's API, then passes the shop's consent and identifies through it; does nothing off Shopify", async () => {
    const calls: string[] = [];
    const timers: (() => void)[] = [];
    const page = (shop: unknown) => ({ Shopify: { shop, customerPrivacy: { analyticsProcessingAllowed: () => true } }, navigator: {},
      document: { cookie: "", addEventListener: () => undefined, querySelector: () => ({ dataset: { shopifyCustomer: "77" } }) },
      sessionStorage: { getItem: () => null }, localStorage: { getItem: () => null },
      setInterval: () => 1, setTimeout: (f: () => void) => { timers.push(f); return 1; } }) as Record<string, unknown>;
    const w = page("a.myshopify.com");
    startShopifyPage(w as never);
    expect(calls).toEqual([]);
    w.nextanalytica = { consent: (on: boolean) => calls.push(`consent:${on}`), identify: (id: string) => calls.push(`identify:${id}`) };
    timers.shift()!();
    expect(calls).toEqual(["consent:true", "identify:shopify:a.myshopify.com:77"]);
    // the website's own banner said no before Shopify's API loaded: Shopify's allowed by default never overrides it
    const w2 = page("a.myshopify.com"), said2: string[] = [], ticks: (() => void)[] = [];
    (w2.Shopify as Record<string, unknown>).customerPrivacy = undefined;
    w2.setInterval = (f: () => void) => { ticks.push(f); return 1; };
    w2.nextanalytica = { consent: (on: boolean) => said2.push(`consent:${on}`), identify: () => undefined };
    startShopifyPage(w2 as never);
    (w2.nextanalytica as { consent(on: boolean): void }).consent(false);
    (w2.Shopify as Record<string, unknown>).customerPrivacy = { analyticsProcessingAllowed: () => true };
    ticks.forEach((t) => t());
    expect(said2).toEqual(["consent:false"]);
    const off = page(undefined);
    off.nextanalytica = w.nextanalytica;
    startShopifyPage(off as never);
    expect(calls).toHaveLength(2);
  });
});
