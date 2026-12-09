import { describe, expect, it } from "vitest";
import { startExt } from "../src/ext-entry";
import { readEntry, watchDataLayer, type DlEvent } from "../src/datalayer";

/** gtag.js pushes its `arguments` object: array-like, not an array. */
function gtag(...a: unknown[]) { return (function (this: unknown) { return arguments; } as (...x: unknown[]) => IArguments)(...a); }

describe("events a website pushes to Google's dataLayer", () => {
  it("reads GTM's objects and gtag's arguments; purchase is an order", () => {
    expect(readEntry({ event: "purchase", ecommerce: { transaction_id: "T-1001", value: 59.9, currency: "EUR", items: [{ item_id: "a" }] } }))
      .toEqual({ order: { ref: "T-1001", value: 59.9, currency: "EUR" } });
    expect(readEntry(gtag("event", "purchase", { transaction_id: 77, value: "12.50", currency: "USD" })))
      .toEqual({ order: { ref: "77", value: 12.5, currency: "USD" } });
    expect(readEntry({ event: "add_to_cart", ecommerce: { value: 20, currency: "UAH", items: [{}, {}] } }))
      .toEqual({ name: "add_to_cart", props: { items: 2 }, o: { value: 20, currency: "UAH" } });
    expect(readEntry(gtag("event", "sign_up", { method: "Google" }))).toEqual({ name: "sign_up", props: { method: "Google" }, o: { value: undefined, currency: undefined } });
    expect(readEntry({ event: "generate_lead", value: 100, currency: "EUR" })).toEqual({ name: "generate_lead", props: undefined, o: { value: 100, currency: "EUR" } });
    expect(readEntry({ event: "formSubmission" })).toEqual({ name: "formSubmission", props: undefined, o: { value: undefined, currency: undefined } });
  });

  it("takes events only: GTM's own, page views, gtag's commands and malformed names are left out", () => {
    for (const x of [{ event: "gtm.js" }, { event: "gtm.click" }, { event: "gtm_custom" }, { event: "page_view" }, { ecommerce: null }, { event: "" }, { event: "2fa" },
      { event: "has space" }, { event: "a".repeat(41) }, { event: 5 }, null, "purchase", gtag("consent", "default", { analytics_storage: "denied" }),
      gtag("config", "G-XYZ"), gtag("js", new Date()), gtag("set", { user_id: "u1" })]) expect(readEntry(x)).toBeUndefined();
  });

  it("never forwards personal data or parameters it wasn't told to take", () => {
    const e = readEntry({ event: "sign_up", method: "jane@example.com", user_data: { email: "jane@example.com", phone_number: "+380671234567" },
      email: "jane@example.com", address: "Main st 1", user_id: "u-42", value: -5, currency: "eur" });
    expect(e).toEqual({ name: "sign_up", props: { method: "[email]" }, o: { value: undefined, currency: undefined } });
    expect(JSON.stringify(e)).not.toMatch(/jane|380|Main|u-42/);
    expect(readEntry({ event: "purchase", ecommerce: { transaction_id: "jane@example.com", value: 1e12 } })).toEqual({ order: { ref: "[email]", value: undefined, currency: undefined } });
  });

  it("reads what was pushed before it started, then each later push, each once", () => {
    const dl: unknown[] = [{ event: "gtm.js" }, { event: "view_item", ecommerce: { items: [{}] } }];
    let tick = () => {};
    const w = { dataLayer: dl, setInterval: (f: () => void) => { tick = f; return 0; } }, got: DlEvent[] = [];
    watchDataLayer(w, (e) => got.push(e));
    expect(got.map((e) => ("name" in e ? e.name : "order"))).toEqual(["view_item"]);
    dl.push({ event: "begin_checkout" });
    tick(); tick();
    expect(got.map((e) => ("name" in e ? e.name : "order"))).toEqual(["view_item", "begin_checkout"]);
    // GTM swaps push for its own (which calls ours): still read once
    const before = dl.push;
    dl.push = function (this: unknown[], ...a: unknown[]) { return before.apply(this, a); };
    dl.push(gtag("event", "purchase", { transaction_id: "9" }));
    tick();
    expect(got.at(-1)).toEqual({ order: { ref: "9", value: undefined, currency: undefined } });
    expect(got).toHaveLength(3);
    // a page that swaps the array: the new one is read from its start
    w.dataLayer = [{ event: "login" }];
    tick();
    expect(got.at(-1)).toMatchObject({ name: "login" });
    expect(got).toHaveLength(4);
  });

  it("a page that pushes in a loop sends at most 100, and a hostile dataLayer never throws into the page", () => {
    const dl: unknown[] = Array.from({ length: 150 }, () => ({ event: "tick" })), got: DlEvent[] = [];
    watchDataLayer({ dataLayer: dl, setInterval: () => 0 }, (e) => got.push(e));
    expect(got).toHaveLength(100);
    const hostile = Object.defineProperty({ setInterval: () => 0 }, "dataLayer", { get() { throw new Error("no"); } });
    expect(() => watchDataLayer(hostile, () => undefined)).not.toThrow();
  });

  it("x.js reads the dataLayer only when t.js says so, as custom events and orders", () => {
    const w = { location: { search: "" }, addEventListener: () => undefined, setInterval: () => 0, document: { visibilityState: "visible" },
      performance: { getEntriesByType: () => [] }, dataLayer: [{ event: "sign_up", method: "GitHub" }, { event: "purchase", ecommerce: { transaction_id: "A1", value: 9, currency: "EUR" } }] };
    const run = (on: boolean) => {
      const got: string[] = [];
      startExt({ e: { g: [], cmp: false }, v: false, dl: () => on, path: () => "/", track: (n, p) => got.push(`${n}:${JSON.stringify(p)}`), order: (o) => got.push(`order:${o.ref}:${o.value}:${o.currency}`),
        vitals: () => undefined, consent: () => undefined }, w as never);
      return got;
    };
    expect(run(false)).toEqual([]);
    expect(run(true)).toEqual(['sign_up:{"method":"GitHub"}', "order:A1:9:EUR"]);
  });

  it("a dataLayer switched off after x.js started (a late config) is read no further", () => {
    const w = { location: { search: "" }, addEventListener: () => undefined, setInterval: () => 0, document: { visibilityState: "visible" },
      performance: { getEntriesByType: () => [] }, dataLayer: [{ event: "sign_up", method: "GitHub" }] as unknown[] };
    let on = true;
    const got: string[] = [];
    startExt({ e: { g: [], cmp: false }, v: false, dl: () => on, path: () => "/", track: (n) => got.push(n), order: (o) => got.push(`order:${o.ref}`),
      vitals: () => undefined, consent: () => undefined }, w as never);
    w.dataLayer.push({ event: "purchase", ecommerce: { transaction_id: "A1" } });
    on = false;
    w.dataLayer.push({ event: "purchase", ecommerce: { transaction_id: "A2" } });
    expect(got).toEqual(["sign_up", "order:A1"]);
  });
});
