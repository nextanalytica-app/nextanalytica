import { describe, expect, it } from "vitest";
import { ga4, ga4Range, ga4Start } from "../src/sources/ga4.ts";
import { gscRange, gscStart } from "../src/sources/gsc.ts";
import type { PullContext } from "../src/sources/sync.ts";

const ctx = (http: (path: string, body: any) => Response | Promise<Response>, target = "properties/2"): PullContext => ({
  token: {}, since: Date.parse("2026-10-18T00:00:00Z") / 1000, domain: "shop.io", domains: ["shop.io"], target, targetName: "Shop",
  day: d => d.toISOString().slice(0, 10), googleAccess: async () => "ya29", setAccount: () => {}, publicHttp: fetch,
  http: (async (u: string, init: RequestInit) => http(new URL(u).pathname, init?.body ? JSON.parse(String(init.body)) : undefined)) as unknown as typeof fetch,
});
const quota = (hc: number, hr: number, dc: number, dr: number) => ({ tokensPerHour: { consumed: hc, remaining: hr }, tokensPerDay: { consumed: dc, remaining: dr } });
const row = (dims: string[], mets: string[]) => ({ dimensionValues: dims.map(value => ({ value })), metricValues: mets.map(value => ({ value })) });

describe("ga4Range", () => {
  it("builds the three reports, maps their rows, pages by offset and reports the quota", async () => {
    const bodies: any[] = [];
    const rows = await ga4Range(ctx((path, b) => {
      expect(path).toBe("/v1beta/properties/2:runReport");
      bodies.push(b);
      const dims = b.dimensions.map((d: { name: string }) => d.name).join(",");
      if (dims === "date,sessionSourceMedium,sessionCampaignName") return Response.json({ rowCount: 1, rows: [row(["20261115", "google / organic", "(not set)"], ["57", "3"])], propertyQuota: quota(10, 39_990, 10, 199_990) });
      if (dims === "date,pagePath") return Response.json(b.offset ? { rowCount: 3, rows: [row(["20261115", "/c"], ["1"])], propertyQuota: quota(30, 39_970, 30, 199_970) }
        : { rowCount: 3, rows: [row(["20261115", "/a"], ["5"]), row(["20261115", "/b"], ["4"])], propertyQuota: quota(20, 39_980, 20, 199_980) });
      if (dims === "date,landingPage") return Response.json({ rowCount: 5, rows: [row(["20261115", "/a"], ["2"]), row(["20261115", "/a?utm_source=x"], ["1"]), row(["20261115", "/c"], ["1"]), row(["20261115", "/z"], ["2"]), row(["20261115", "(not set)"], ["4"])], propertyQuota: quota(35, 39_965, 35, 199_965) });
      if (dims === "date,countryId,deviceCategory") return Response.json({ rowCount: 1, rows: [row(["20261115", "US", "Mobile"], ["8", "1"])], propertyQuota: quota(40, 39_960, 40, 199_960) });
      throw new Error(`unexpected ${dims}`);
    }), "2026-11-01", "2026-11-15");
    expect(rows.tables.map(t => t.table)).toEqual(["src_analytics_daily", "src_analytics_pages_daily", "src_analytics_geo_daily"]);
    expect(rows.tables[0]!.rows).toEqual([{ day: "2026-11-15", source_medium: "google / organic", campaign: "", sessions: 57, key_events: 3 }]);
    expect(rows.tables[1]!.rows).toEqual([{ day: "2026-11-15", page_path: "/a", pageviews: 5, entries: 3 }, { day: "2026-11-15", page_path: "/b", pageviews: 4, entries: 0 }, { day: "2026-11-15", page_path: "/c", pageviews: 1, entries: 1 }, { day: "2026-11-15", page_path: "/z", pageviews: 0, entries: 2 }]);
    expect(rows.tables[2]!.rows).toEqual([{ day: "2026-11-15", country: "US", device: "mobile", sessions: 8, key_events: 1 }]);
    expect(rows.quota).toEqual({ hourLeft: 39_960, hourTotal: 40_000, dayLeft: 199_960, dayTotal: 200_000 });
    expect(bodies.every(b => b.returnPropertyQuota === true && b.limit === 100_000 && b.dateRanges[0].startDate === "2026-11-01" && b.dateRanges[0].endDate === "2026-11-15")).toBe(true);
    expect(bodies.find(b => b.dimensions.length === 2 && b.offset)).toMatchObject({ offset: 2, metrics: [{ name: "screenPageViews" }] });
    expect(bodies.find(b => b.dimensions[1]?.name === "landingPage")).toMatchObject({ metrics: [{ name: "sessions" }], limit: 100_000 });
    expect(JSON.stringify(bodies)).not.toContain("entrances");
    expect(bodies.at(-1).metrics).toEqual([{ name: "sessions" }, { name: "keyEvents" }]);
  });

  it("reports what our app has left of its own hourly share of the property (tokensPerProjectPerHour), when Google says", async () => {
    const r = await ga4Range(ctx(() => Response.json({ rowCount: 0, rows: [], propertyQuota: { ...quota(10, 39_990, 10, 199_990), tokensPerProjectPerHour: { consumed: 10, remaining: 6_500 } } })), "2026-11-01", "2026-11-15");
    expect(r.quota).toEqual({ hourLeft: 39_990, hourTotal: 40_000, dayLeft: 199_990, dayTotal: 200_000, projectHourLeft: 6_500 });
    await expect(ga4Range(ctx(() => Response.json({ propertyQuota: { tokensPerProjectPerHour: { remaining: 0 }, tokensPerHour: { remaining: 900 }, tokensPerDay: { remaining: 9_000 } }, error: { message: "Exhausted" } }, { status: 429 })), "2026-11-01", "2026-11-15"))
      .rejects.toMatchObject({ quota: "hour" });
  });

  it("stops asking past the rows one read may have, marked as too big", async () => {
    let n = 0;
    const big = ctx(() => { n++; return Response.json({ rowCount: 1_000, rows: [row(["20261115", "/a", ""], ["1", "1"]), row(["20261115", "/b", ""], ["1", "1"])] }); });
    await expect(ga4Range({ ...big, maxRows: 3 }, "2026-11-01", "2026-11-15")).rejects.toMatchObject({ size: true, message: expect.stringMatching(/more than 3 rows/) });
    expect(n).toBe(2);
  });

  it("a quota answer throws with which quota it was", async () => {
    const out = (message: string) => ga4Range(ctx(() => Response.json({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message } }, { status: 429 })), "2026-11-01", "2026-11-15");
    await expect(out("Exhausted property tokens per day for a property")).rejects.toMatchObject({ quota: "day" });
    await expect(out("Exhausted property tokens per hour for a property")).rejects.toMatchObject({ quota: "hour" });
  });

  it("a non-OK answer carries Google's own message, scrubbed and cut to 200 characters", async () => {
    const out = (status: number, message: string) => ga4Range(ctx(() => Response.json({ error: { code: status, message } }, { status })), "2026-11-01", "2026-11-15");
    await expect(out(400, "Field entrances is not a valid metric")).rejects.toThrow("Google Analytics answered 400: Field entrances is not a valid metric");
    const long = await out(500, "x".repeat(500)).catch((e: Error) => e.message);
    expect(long).toBe(`Google Analytics answered 500: ${"x".repeat(200)}`);
    await expect(ga4Range(ctx(() => new Response("<html>", { status: 502 })), "2026-11-01", "2026-11-15")).rejects.toThrow(/^Google Analytics answered 502$/);
  });

  it("pull is the first table, for the days since", async () => {
    const reports: string[] = [];
    const rows = await ga4.pull(ctx((_p, b) => { reports.push(b.dimensions.length); return Response.json({ rows: [row(["20261115", "google / organic", ""], ["1", "0"])] }); }));
    expect(rows).toEqual([{ day: "2026-11-15", source_medium: "google / organic", campaign: "", sessions: 1, key_events: 0 }]);
  });
});

describe("ga4Start", () => {
  const start = (createTime?: string) => ga4Start(ctx(path => { expect(path).toBe("/v1beta/properties/2"); return Response.json({ createTime }); }));
  it("is the createTime day, never before 2020-08-01", async () => {
    expect(await start("2021-03-14T09:30:00.123Z")).toBe("2021-03-14");
    expect(await start("2017-01-02T00:00:00Z")).toBe("2020-08-01");
    expect(await start(undefined)).toBe("2020-08-01");
  });
});

describe("Search Console history", () => {
  it("gscStart is 16 months back", () => {
    expect(gscStart("2026-11-20")).toBe("2025-07-20");
    expect(gscStart("2026-01-31")).toBe("2024-09-30");
  });
  it("gscRange asks one day at a time, at most 25,000 rows a day", async () => {
    const asked: any[] = [];
    const rows = await gscRange(ctx((_p, b) => { asked.push(b); return Response.json({ rows: [{ keys: [b.startDate, "https://shop.io/", "q", "MOBILE", "deu"], clicks: 2, impressions: 10, position: 3 }] }); }, "sc-domain:shop.io"), "2026-11-01", "2026-11-03");
    expect(asked.map(b => [b.startDate, b.endDate, b.rowLimit, b.startRow ?? 0])).toEqual([["2026-11-01", "2026-11-01", 25_000, 0], ["2026-11-02", "2026-11-02", 25_000, 0], ["2026-11-03", "2026-11-03", 25_000, 0]]);
    expect(rows).toEqual(["2026-11-01", "2026-11-02", "2026-11-03"].map(day => ({ day, page: "https://shop.io/", query: "q", device: "mobile", country: "DEU", clicks: 2, impressions: 10, position_weighted: 30 })));
  });
  it("a 429 throws quota hour", async () => {
    await expect(gscRange(ctx(() => new Response("{}", { status: 429 }), "sc-domain:shop.io"), "2026-11-01", "2026-11-01")).rejects.toMatchObject({ quota: "hour" });
  });
});

describe("GA4 429 and paging details", () => {
  const out = (body: unknown, status = 429) => ga4Range(ctx(() => new Response(typeof body === "string" ? body : JSON.stringify(body), { status })), "2026-11-01", "2026-11-15");
  it("a quota error keeps a short scrubbed raw message, and propertyQuota or details decide hour or day", async () => {
    await expect(out({ propertyQuota: { tokensPerDay: { remaining: 0 }, tokensPerHour: { remaining: 50 } }, error: { message: "Exhausted per hour" } })).rejects.toMatchObject({ quota: "day" });
    await expect(out({ propertyQuota: { tokensPerHour: { remaining: 0 }, tokensPerDay: { remaining: 9 } }, error: { message: "x per day" } })).rejects.toMatchObject({ quota: "hour" });
    await expect(out({ error: { message: "Quota exceeded", details: [{ violations: [{ subject: "tokensPerDay" }, { description: "tokens per day" }] }] } })).rejects.toMatchObject({ quota: "day" });
    const long = await out({ error: { message: `Exhausted property tokens per day ${"x".repeat(500)}` } }).catch(e => e as Error) as Error;
    expect(long).toMatchObject({ quota: "day" });
    expect(long.message).toContain("Exhausted property tokens per day");
    expect(long.message.length).toBeLessThan(330);
  });
  it("orders every page by date and the report's dimensions", async () => {
    const bodies: any[] = [];
    await ga4Range(ctx((_p, b) => { bodies.push(b); return Response.json({ rows: [] }); }), "2026-11-01", "2026-11-15");
    expect(bodies[1].orderBys).toEqual([{ dimension: { dimensionName: "date" } }, { dimension: { dimensionName: "pagePath" } }]);
  });
  it("throws instead of cutting a report short at the page cap", async () => {
    let n = 0;
    await expect(ga4Range(ctx(() => { n++; return Response.json({ rowCount: 100_000_000, rows: [row(["20261115", "/a", ""], ["1", "1"])] }); }), "2026-11-01", "2026-11-15")).rejects.toThrow(/more than .* rows/);
    expect(n).toBe(50);
  });
});
