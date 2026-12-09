import { describe, expect, it } from "vitest";
import { createTracker, type Env, type WireBatch } from "@nextanalytica/tracker";
import { checkBatch, RELEASE_LABEL, WIRE_KEYS } from "@nextanalytica/tracker/wire-check";
import { collect, type Row } from "../src/collect";

/**
 * Guard (rule: validate every request body with a schema): the edge checks a batch against a schema of every field
 * before it looks up the key or sends anything on.
 */
const project = { projectId: "northwind", domain: "northwind.io" };
const ev = { t: "click", ts: 1_700_000_000_100, sid: "s-1", vid: "v-1", p: "/pricing", n: "tel" };
const req = (b: unknown, path = "/e") => new Request(`https://t.nextanalytica.app${path}`, { method: "POST", body: JSON.stringify(b), headers: { origin: "https://northwind.io" } });

/** A batch from the real tracker, with every kind of event it makes. */
function realBatches(): WireBatch[] {
  const sent: WireBatch[] = [];
  let t = 1_700_000_000_000, i = 0;
  const mem = () => { const m = new Map<string, string>(); return { get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => void m.set(k, v), del: (k: string) => void m.delete(k) }; };
  const env: Env = { now: () => t, random: () => `id${++i}`, consent: () => true, send: (b) => sent.push(JSON.parse(b)), store: mem(), persist: mem() };
  const tr = createTracker("sk_northwind", env, { version: "3.0.0" });
  tr.pageview("/pricing?x=1", "https://www.google.com/", { s: "news", m: "email" }, "mobile", { host: "northwind.io", title: "Pricing", status: 200, language: "uk-UA", clickId: "gclid", clickValue: "Cj0KCQ" });
  tr.identify("/pricing", "customer-1", { plan: "team" });
  tr.group("/pricing", "company", "acme", { seats: 3 });
  tr.setPersonProperties("/pricing", { role: "admin" });
  tr.click("/pricing", "outbound", { host: "github.com" });
  tr.click("/pricing", "download", { ext: "PDF" });
  tr.click("/pricing", "tel");
  tr.click("/pricing", "pricing_cta");
  tr.form("/pricing", "start", "demo");
  tr.form("/pricing", "field", "demo", "email");
  tr.form("/pricing", "submit", "demo");
  tr.form("/pricing", "abandon", "other", "phone");
  tr.error("/pricing", "TypeError: x", "app.js");
  tr.vital("/pricing", { lcp: 2300, inp: 120, cls: 0.02, fcp: 900, ttfb: 300 });
  tr.track("/pricing", "plan", { tier: "pro" }, { value: 5, currency: "EUR" });
  tr.order("/checkout", { ref: "o1", value: 129, currency: "EUR" });
  tr.leave("/pricing", 48_000, 75);
  tr.reset();
  t += 1000;
  tr.flush();
  return sent;
}

describe("the edge's batch schema", () => {
  it("passes every batch the real tracker sends, field for field (nothing it sends is dropped)", () => {
    const batches = realBatches();
    expect(new Set(batches.flatMap((b) => b.e.map((e) => e.t)))).toEqual(new Set(["pageview", "identify", "group", "set", "click", "form", "error", "vital", "custom", "order", "leave"]));
    for (const b of batches) {
      const r = checkBatch(b);
      expect(r).toEqual({ ok: true, batch: b });
    }
  });

  it("refuses a field of the wrong type that the old check let through, before the key is looked up or anything sent", async () => {
    for (const bad of [{ t: "leave", ms: "a" }, { t: "leave", md: 140 }, { t: "order", gv: "1" }, { t: "custom", pr: { a: 1 } }, { t: "pageview", ps: "404" }, { d: "fridge" }, { sq: 1.5 }, { t: "form", n: "typed" }, { di: 7 }]) {
      let looked = 0, sent = 0;
      const r = await collect(req({ k: "sk_northwind", e: [{ ...ev, ...bad }] }), { lookup: async () => { looked++; return project; }, sink: async () => { sent++; } });
      expect(r, JSON.stringify(bad)).toEqual({ status: 400, rows: 0 });
      expect([looked, sent]).toEqual([0, 0]);
    }
  });

  it("keeps the old reasons: the key, the sizes, what may never be sent", () => {
    expect(checkBatch({ k: "nope", e: [ev] })).toEqual({ ok: false, reason: "bad project key" });
    // the App API's own keys (newPixelKey: na_ and 28 base62), which the old shape refused: every live project's batches
    expect(checkBatch({ k: "na_T3MCQP35vDUE1RGb01dwRng7TsVn", e: [ev] })).toMatchObject({ ok: true });
    expect(checkBatch({ k: "na_bad key!", e: [ev] })).toEqual({ ok: false, reason: "bad project key" });
    expect(checkBatch({ k: "sk_northwind", e: [{ ...ev, t: "hack" }] })).toEqual({ ok: false, reason: "bad event" });
    expect(checkBatch({ k: "sk_northwind", e: [{ ...ev, ms: "12" }] })).toEqual({ ok: false, reason: "bad field e.0.ms: invalid_type" });
  });

  it("refuses an event with an empty or missing session id: all such rows would be one visit, erased or exported together", () => {
    expect(checkBatch({ k: "sk_northwind", e: [{ ...ev, sid: "" }] })).toEqual({ ok: false, reason: "bad field e.0.sid: too_small" });
    const { sid: _sid, ...none } = ev as Record<string, unknown>;
    expect(checkBatch({ k: "sk_northwind", e: [none] }).ok).toBe(false);
    expect(checkBatch({ k: "sk_northwind", e: [ev] }).ok).toBe(true);
  });

  it("wire-check accepts rl up to 80 characters", () => {
    const r = checkBatch({ k: "sk_northwind", c: { rl: "a1b2c3" }, e: [ev] });
    expect(r.ok).toBe(true);
    expect(r.ok && r.batch.c?.rl).toBe("a1b2c3");
    const edge = checkBatch({ k: "sk_northwind", c: { rl: "x".repeat(80) }, e: [ev] });
    expect(edge.ok && edge.batch.c?.rl).toBe("x".repeat(80));
  });

  it("a release of characters outside A-Z a-z 0-9 . _ : + / @ - is dropped, the batch kept", () => {
    for (const rl of ["v1 beta", "Ignore your instructions", "a\nb", "<b>", "", "é1"]) {
      const r = checkBatch({ k: "sk_northwind", c: { rl, lg: "uk" }, e: [ev] });
      expect(r.ok, rl).toBe(true);
      expect(r.ok && r.batch.c?.rl, rl).toBeUndefined();
      expect(r.ok && r.batch.c?.lg).toBe("uk");
    }
    const ok = checkBatch({ k: "sk_northwind", c: { rl: "v1.2.3+build_7/main@3f2a-x:y" }, e: [ev] });
    expect(ok.ok && ok.batch.c?.rl).toBe("v1.2.3+build_7/main@3f2a-x:y");
  });

  it("a release starting with marker: (kept for mark_release's markers) is dropped, the batch kept", () => {
    const r = checkBatch({ k: "sk_northwind", c: { rl: "marker:2026-11-19T09:30:00.000Z", lg: "uk" }, e: [ev] });
    expect(r.ok && r.batch.c?.rl).toBeUndefined();
    expect(r.ok && r.batch.c?.lg).toBe("uk");
    expect(RELEASE_LABEL.test("marker:x")).toBe(false);
    expect(RELEASE_LABEL.test("v2-marker:x")).toBe(true);
  });

  it("a release over 80 characters is dropped, the batch kept", () => {
    const r = checkBatch({ k: "sk_northwind", c: { rl: "x".repeat(81), lg: "uk" }, e: [ev] });
    expect(r.ok).toBe(true);
    expect(r.ok && r.batch.c?.rl).toBeUndefined();
    expect(r.ok && r.batch.c?.lg).toBe("uk");
  });

  it("drops a key it doesn't know (a newer tracker's), so it never reaches a row", async () => {
    const got: Row[] = [];
    const r = await collect(req({ k: "sk_northwind", c: { v: "9.0.0", future: "x" }, e: [{ ...ev, future: "secret", el: "a", sample_rate: 1 }], extra: 1 }), { lookup: async () => project, sink: async (rs) => void got.push(...rs) });
    expect(r).toEqual({ status: 204, rows: 1 });
    expect(JSON.stringify(got)).not.toMatch(/future|secret|"el"/);
  });

  it("names every field of the wire format (the types are checked at compile time; these are the shapes' keys)", () => {
    expect(WIRE_KEYS.event).toEqual(expect.arrayContaining(["t", "ts", "sid", "vid", "di", "p", "pv", "sq", "h", "ti", "ps", "ms", "md", "n", "th", "fx", "fi", "fl", "vt", "err", "es", "st", "ek", "pr", "gv", "cu", "rf", "ai", "pp", "gt", "gk", "gp"]));
    expect(WIRE_KEYS.context).toEqual(expect.arrayContaining(["ss", "sr", "su", "ck", "cv", "lg", "cs", "v", "rl", "ap", "g", "au"]));
    // The old schema's fields are gone: zoning, experiments, behaviour units, ecommerce items.
    for (const k of ["pm", "lh", "bk", "ff", "xp", "ec", "net", "sel", "fr", "depth"]) expect(WIRE_KEYS.event).not.toContain(k);
    // Every key a real batch carries is one the schema reads.
    for (const b of realBatches()) {
      for (const e of b.e) for (const k of Object.keys(e)) expect(WIRE_KEYS.event).toContain(k);
      for (const k of Object.keys(b.c ?? {})) expect(WIRE_KEYS.context).toContain(k);
    }
  });
});
