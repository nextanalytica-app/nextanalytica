import { describe, expect, it } from "vitest";
import type { WireBatch, WireEvent } from "@nextanalytica/tracker/wire";
import { devSignals } from "../src/devsignals";

const ev = (e: Partial<WireEvent>): WireEvent => ({ t: "pageview", ts: 1, sid: "s", vid: "v", p: "/", ...e }) as WireEvent;
const batch = (...e: WireEvent[]): WireBatch => ({ k: "sk_x", e });

describe("devSignals", () => {
  it("picks errors, failed requests, statuses and vitals; nothing else", () => {
    expect(devSignals(batch(
      ev({ t: "error", p: "/cart", err: "x is undefined", es: "app.js:1:2" }),
      ev({ t: "error", p: "/cart", err: "boom" }),
      ev({ t: "error", p: "/pay", err: "POST /api/checkout → 500", ek: "request" }),
      ev({ t: "pageview", p: "/gone", ps: 404 }),
      ev({ t: "pageview", p: "/ok", ps: 200 }),
      ev({ t: "pageview", p: "/plain" }),
      ev({ t: "vital", p: "/", vt: { cls: 0.12, ttfb: 90, lcp: 4200, inp: 180 } }),
      ev({ t: "click", p: "/", n: "go" }),
    ))).toEqual([
      { path: "/cart", kind: "error", text: "x is undefined at app.js:1:2" },
      { path: "/cart", kind: "error", text: "boom" },
      { path: "/pay", kind: "request", text: "POST /api/checkout → 500" },
      { path: "/gone", kind: "status", text: "404" },
      { path: "/", kind: "vital", text: "lcp=4200 inp=180 cls=0.12 ttfb=90" },
    ]);
  });

  it("at most 20 signals of 300 characters", () => {
    expect(devSignals(batch(...Array.from({ length: 30 }, (_, i) => ev({ t: "error", err: `e${i}` }))))).toHaveLength(20);
    const [s] = devSignals(batch(ev({ t: "error", p: "/" + "p".repeat(500), err: "m".repeat(1000) })));
    expect(s!.text).toHaveLength(300);
    expect(s!.path).toHaveLength(300);
  });

  it("scrubs a forged batch itself: no email or token in a path or text", () => {
    const out = JSON.stringify(devSignals(batch(
      ev({ t: "error", p: "/a/jane@example.com?token=abcdef1234567890abcdef", err: "failed for jane@example.com with Bearer abcdef1234567890abcdef1234", es: "x.js?k=jane@example.com:1:2" }),
      ev({ t: "pageview", p: "/b?email=jane@example.com", ps: 500 }),
    )));
    expect(out).not.toMatch(/jane@example|abcdef1234567890|token=|email=/);
    expect(devSignals(batch(ev({ t: "error", p: "?x=1", err: "e" })))[0]!.path).toBe("/");
  });

  it("a failed page view that carries vitals gives both signals", () => {
    expect(devSignals(batch(ev({ t: "pageview", p: "/x", ps: 500, vt: { lcp: 3000 } })))).toEqual([
      { path: "/x", kind: "status", text: "500" }, { path: "/x", kind: "vital", text: "lcp=3000" }]);
  });
});
