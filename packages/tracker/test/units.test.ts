import { describe, expect, it } from "vitest";
import { createTracker, invalid, type Env, type WireBatch } from "../src";

/**
 * The tracker's units (DATA-ARCHITECTURE §7.2): the session's context once per batch, each page view with its id,
 * number, title and status, and the v1 events: leave, click, form, vital, error, custom, order.
 */
function env(consent: boolean | null = true) {
  const sent: WireBatch[] = [];
  let t = 1_800_000_000_000;
  let n = 0;
  const mem = () => { const m = new Map<string, string>(); return { get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => void m.set(k, v), del: (k: string) => void m.delete(k) }; };
  const e: Env & { c: boolean | null; tick(ms: number): void } = {
    c: consent, now: () => t, tick: (ms) => { t += ms; }, random: () => `id${++n}`, consent: () => e.c,
    send: (b) => sent.push(JSON.parse(b)), store: mem(), persist: mem(),
  };
  return { e, sent };
}
const page = { host: "northwind.io", title: "Pricing – Northwind", status: 200, language: "uk-UA" };

describe("the tracker's units", () => {
  it("stamps the session on the batch: its start, where it came from, the ad click, the language", () => {
    const { e, sent } = env();
    const t = createTracker("sk_northwind", e, { version: "3.0.0" });
    t.pageview("/pricing", "https://www.google.com/", { s: "news", m: "email", c: "oct", ct: "hero", tm: "analytics" }, "mobile", { ...page, clickId: "gclid", clickValue: "Cj0KCQ-abc" });
    e.tick(5000);
    t.pageview("/signup", "", undefined, "mobile", { ...page, title: "Sign up", status: 404 });
    t.flush();
    const b = sent[0]!;
    expect(b.c).toEqual({ ss: 1_800_000_000_000, sr: "https://www.google.com/", su: { s: "news", m: "email", c: "oct", ct: "hero", tm: "analytics" }, ck: "gclid", cv: "Cj0KCQ-abc", lg: "uk-UA", cs: "granted", v: "3.0.0" });
    expect(b.e.map((x) => [x.p, x.sq, x.ti, x.h, x.ps])).toEqual([["/pricing", 1, "Pricing – Northwind", "northwind.io", 200], ["/signup", 2, "Sign up", "northwind.io", 404]]);
    expect(b.e[0]!.pv).not.toBe(b.e[1]!.pv);
    expect(b.e[1]!.r).toBeUndefined(); // the page's own referrer is the site; the session keeps where it came from
  });

  it("every event of a page view carries its id; leave says how long it was in front and how far it was read", () => {
    const { e, sent } = env();
    const t = createTracker("sk_northwind", e);
    t.pageview("/", "", undefined, "desktop", page);
    t.click("/", "outbound", { host: "calendly.com" });
    t.leave("/", 48_200.4, 75.6);
    t.leave("/", -5, 140);
    t.flush();
    const [pv, click, leave, odd] = sent[0]!.e;
    expect(click).toMatchObject({ t: "click", pv: pv!.pv, n: "outbound", th: "calendly.com" });
    expect(leave).toMatchObject({ t: "leave", pv: pv!.pv, ms: 48_200, md: 76 });
    expect(odd).toMatchObject({ ms: 0, md: 100 });
  });

  it("clicks: outbound, tel, mailto, downloads and data-na-event names; forms by step; errors with their file; vitals", () => {
    const { e, sent } = env();
    const t = createTracker("sk_northwind", e);
    t.pageview("/", "", undefined, "desktop", page);
    t.click("/", "tel"); t.click("/", "mailto"); t.click("/", "download", { ext: "PDF" }); t.click("/", "pricing_cta");
    t.form("/", "start", "signup"); t.form("/", "field", "signup", "company"); t.form("/", "abandon", "signup", "company");
    t.error("/", "TypeError: x is undefined", "/app.js:120:7");
    t.vital("/", { lcp: 2310, inp: 180, cls: 0.04, fcp: 1200, ttfb: 420 });
    t.flush();
    expect(sent[0]!.e.slice(1)).toMatchObject([
      { t: "click", n: "tel" }, { t: "click", n: "mailto" }, { t: "click", n: "download", fx: "pdf" }, { t: "click", n: "pricing_cta" },
      { t: "form", n: "start", fi: "signup" }, { t: "form", n: "field", fi: "signup", fl: "company" }, { t: "form", n: "abandon", fi: "signup", fl: "company" },
      { t: "error", err: "TypeError: x is undefined", es: "/app.js:120:7" }, { t: "vital", vt: { lcp: 2310, inp: 180, cls: 0.04, fcp: 1200, ttfb: 420 } },
    ]);
    expect(invalid(sent[0])).toBeNull();
  });

  it("custom events with up to 10 short properties and a value; orders with their reference", () => {
    const { e, sent } = env();
    const t = createTracker("sk_northwind", e);
    t.pageview("/", "", undefined, "desktop", page);
    t.track("/", "video_played", { plan: "team", n: 3, ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${i}`, "v".repeat(200)])) }, { value: 49, currency: "EUR" });
    t.order("/checkout", { ref: "#10412", value: 129.5, currency: "EUR" });
    t.flush();
    const [, custom, order] = sent[0]!.e;
    expect(custom).toMatchObject({ t: "custom", n: "video_played", pr: { plan: "team", n: "3" }, gv: 49, cu: "EUR" });
    expect(Object.keys(custom!.pr!)).toHaveLength(10);
    expect(Object.values(custom!.pr!).every((v) => v.length <= 100)).toBe(true);
    expect(order).toMatchObject({ t: "order", rf: "#10412", gv: 129.5, cu: "EUR" });
  });

  it("without consent: no identity at all, and the consent mode says so", () => {
    const { e, sent } = env(null);
    const t = createTracker("sk_northwind", e, { cookieless: true });
    t.pageview("/", "", undefined, "desktop", page);
    t.identify("/", "customer-881");
    t.flush();
    expect(sent[0]!.c!).toMatchObject({ cs: "none" });
    expect(sent[0]!.e.map((x) => x.t)).toEqual(["pageview"]);
    expect(sent[0]!.e[0]!.di).toBeUndefined();
  });

  it("a batch never mixes two sessions", () => {
    const { e, sent } = env();
    const t = createTracker("sk_northwind", e);
    t.pageview("/", "", undefined, "desktop", page);
    e.tick(31 * 60 * 1000);
    t.pageview("/again", "https://bing.com/", undefined, "desktop", page);
    t.flush();
    expect(sent).toHaveLength(2);
    expect(sent[0]!.e[0]!.sid).not.toBe(sent[1]!.e[0]!.sid);
    expect(sent[0]!.e[0]!.vid).toBe(sent[1]!.e[0]!.vid); // the same first-party id across visits
    expect(sent[1]!.c).toMatchObject({ sr: "https://bing.com/" });
  });

  it("a visit that starts on a return to a tab left open is a new session, with no source", () => {
    const { e, sent } = env();
    const t = createTracker("sk_northwind", e);
    t.pageview("/pricing?email=ann@example.com", "https://google.com/", undefined, "desktop", page);
    t.flush();
    // Back after 40 minutes: no page view, but reading the page and leaving it is a new visit there.
    e.tick(40 * 60 * 1000);
    t.leave("/pricing?email=ann@example.com", 95_000, 80);
    t.flush();
    expect(sent.at(-1)!.e[0]!.sid).not.toBe(sent[0]!.e[0]!.sid);
    expect(sent.at(-1)!.e[0]!.p).not.toMatch(/ann@/);
    expect(sent.at(-1)!.c!.sr).toBeUndefined();
  });
});
