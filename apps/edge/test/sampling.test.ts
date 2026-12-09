import { describe, expect, it } from "vitest";
import { SLOW_MS } from "../../../vitest.shared";
import { collect, sampleWeight, type Row, type ProjectEntry } from "../src/collect";

/**
 * Over its plan's events for the month, a project keeps about 1 visitor in 10, whole: every event of a
 * kept visitor, none of a dropped one, each kept row weighted by the rate. The rule travels in the project's key entry
 * (`sample`), set by the API's hourly sweep; the edge counts nothing itself.
 */
const NOW = Date.UTC(2026, 9, 22, 12);
const MONTH = "2026-10";
const base: ProjectEntry = { projectId: "northwind", domain: "northwind.io", salt: "a".repeat(64) };
const over: ProjectEntry = { ...base, sample: { month: MONTH, rate: 10 } };
const ev = (vid: string, sid = `s-${vid}`, extra: object = {}) => ({ t: "pageview", ts: NOW, sid, vid, p: "/pricing", ...extra });
const req = (e: object[]) => new Request("https://t.nextanalytica.app/e", { method: "POST", body: JSON.stringify({ k: "sk_northwind", e }), headers: { origin: "https://northwind.io" } });
const run = async (project: ProjectEntry, e: object[]) => {
  const got: Row[] = [];
  const r = await collect(req(e), { lookup: async () => project, sink: async (rs) => void got.push(...rs), now: NOW });
  return { ...r, got };
};
const vids = Array.from({ length: 2000 }, (_, i) => `visitor-${i}`);

describe("over the plan's events: a sample of whole visitors", () => {
  it("under the allowance every event is kept, with no weight", async () => {
    const r = await run(base, [ev("v1"), ev("v1", "s-v1", { t: "click", n: "tel" })]);
    expect(r.rows).toBe(2);
    for (const row of r.got) expect(row.sample_rate).toBeUndefined();
  });

  it("over it, about 1 visitor in 10 is kept, and each kept row stands for 10", async () => {
    let kept = 0;
    for (const v of vids) {
      const r = await run(over, [ev(v)]);
      expect(r.status).toBe(204); // the same answer either way: the page learns nothing
      if (r.rows) { kept++; expect(r.got[0]!.sample_rate).toBe(10); }
    }
    expect(kept).toBeGreaterThan(140);
    expect(kept).toBeLessThan(260);
  }, SLOW_MS);

  it("a visitor is kept or dropped whole, across batches and visits, so funnels and paths stay whole", async () => {
    for (const v of vids.slice(0, 200)) {
      const a = await run(over, [ev(v), ev(v, `s-${v}`, { t: "click", n: "tel" })]);
      const b = await run(over, [ev(v, `later-${v}`, { t: "custom", n: "signup" })]);
      expect([0, 2]).toContain(a.rows);
      expect(b.rows).toBe(a.rows / 2);
    }
  }, SLOW_MS);

  it("the choice is keyed by the project's secret salt: a sender can't pick visitor ids that are always kept", async () => {
    const other: ProjectEntry = { ...over, salt: "b".repeat(64) };
    const keptA: string[] = [], keptB: string[] = [];
    for (const v of vids.slice(0, 500)) {
      if ((await sampleWeight(over, v, NOW)) > 0) keptA.push(v);
      if ((await sampleWeight(other, v, NOW)) > 0) keptB.push(v);
    }
    expect(keptA).not.toEqual(keptB);
    expect(keptA.filter((v) => keptB.includes(v)).length).toBeLessThan(keptA.length / 2);
  });

  it("a rule from an earlier month is ignored: a new month starts whole, before the API clears it", async () => {
    const stale: ProjectEntry = { ...base, sample: { month: "2026-09", rate: 10 } };
    let kept = 0;
    for (const v of vids.slice(0, 100)) kept += (await run(stale, [ev(v)])).rows;
    expect(kept).toBe(100);
    expect(await sampleWeight(stale, "v", NOW)).toBe(1);
  });

  it("a malformed rule keeps everything rather than guess (a rate of 1, 0, over 100, or not a whole number)", async () => {
    for (const rate of [0, 1, 101, 2.5, Number.NaN]) expect(await sampleWeight({ ...base, sample: { month: MONTH, rate } }, "v", NOW)).toBe(1);
    expect(await sampleWeight({ ...base, sample: { month: "October", rate: 10 } }, "v", NOW)).toBe(1);
  });

  it("a batch can't set its own weight: the wire format has no such field, and what it doesn't know is dropped", async () => {
    const r = await run(base, [ev("v1", "s1", { sample_rate: 1, sr: 1 })]);
    expect(r.rows).toBe(1);
    expect(r.got[0]!.sample_rate).toBeUndefined();
    let kept = "";
    for (const v of vids) if ((await sampleWeight(over, v, NOW)) > 0) { kept = v; break; }
    const o = await run(over, [ev(kept, "s1", { sample_rate: 1 })]);
    expect(o.rows).toBe(1);
    expect(o.got[0]!.sample_rate).toBe(10);
  });
});
