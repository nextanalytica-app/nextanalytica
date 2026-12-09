import { describe, expect, it } from "vitest";
import { checkPeriod, checkSpec, compile, describeCatalog, historyLine, historyNote, METRICS, PLACE_DIMS, placeMetrics, placesNoteQuery, resolvePeriod, rollupStatements, sinceFor, sinceNote, sinceOf, sourceReachOf, SpecError, TABLES, type ProjectContext } from "../src/index.ts";

const ctx: ProjectContext = { projectId: "p1", today: "2026-11-16", keepDays: 30, conversions: ["demo", "signup"] };
const err = (f: () => unknown) => { try { f(); } catch (e) { return e as SpecError; } throw new Error("no error"); };

describe("the catalog", () => {
  it("every metric reads a table that exists, and every formula only uses its own aggregates", () => {
    for (const x of METRICS) {
      expect(TABLES[x.table]).toBeDefined();
      for (const name of x.formula.match(/\b[a-z]\b/g) ?? []) expect(x.aggs[name], `${x.key}: ${name}`).toBeDefined();
    }
  });
  it("lists the app dimensions on sessions, with definitions", () => {
    const d = describeCatalog();
    for (const k of ["platform", "release", "os_version", "device_model"] as const) {
      expect(d.dimensions.find(x => x.key === k)?.definition, k).toBeTruthy();
      expect(TABLES.sessions.dims[k], k).toBeDefined();
    }
    expect(d.dimensions.find(x => x.key === "platform")?.definition).toMatch(/web, ios or android/);
    // sessions.release fills from the deploy that added it: older web visits have none, whatever their tag said
    expect(d.dimensions.find(x => x.key === "release")?.definition).toMatch(/Web visits from before .* read empty, even when data-release was set/);
  });
  it("describes itself for the agent", () => {
    const d = describeCatalog();
    expect(d.metrics.find(x => x.key === "conversions[conversion]")?.definition).toMatch(/once per visit/);
    expect(d.channels[0]).toBe("Paid search");
  });
});

describe("revenue by channel", () => {
  it("revenue takes the channel Shopify recorded for the buyer's visit", () => {
    expect(() => checkSpec({ metrics: ["revenue"], dimensions: ["channel"], period: "last_7_days" }, ctx)).not.toThrow();
    expect(describeCatalog().metrics.find(x => x.key === "revenue")?.note).toMatch(/Shopify orders carry the channel Shopify recorded/);
  });
  it("revenue says whether the tag tied each order to the visit it happened in", () => {
    const c = compile(checkSpec({ metrics: ["revenue"], dimensions: ["visit"], period: "last_7_days" }, ctx), "p1");
    expect(c.sql).toContain("if(session_id != 0, 'tied to a visit', 'not tied')");
    expect(describeCatalog().dimensions.find(x => x.key === "visit")?.definition).toMatch(/tied to a visit/);
    expect(describeCatalog().metrics.find(x => x.key === "revenue")?.note).toMatch(/the visit the tag put on the cart/);
  });
});

describe("attribution", () => {
  it("is for revenue only, defaults to 28 days, and its dimensions need it", () => {
    const r = checkSpec({ metrics: ["revenue"], dimensions: ["attributed_channel"], period: "last_7_days", attribution: { model: "linear" } }, ctx);
    expect(r.attribution).toEqual({ model: "linear", window_days: 28 });
    expect(compile(r, "p1").sql).toMatch(/person_distinct_id/);
    expect(err(() => checkSpec({ metrics: ["visits"], period: "last_7_days", attribution: { model: "last_click" } }, ctx)).message).toMatch(/attribution/i);
    expect(err(() => checkSpec({ metrics: ["revenue"], dimensions: ["attributed_channel"], period: "last_7_days" }, ctx)).message).toMatch(/attribution/);
    expect(err(() => checkSpec({ metrics: ["revenue"], period: "last_7_days", attribution: { model: "last_click", window_days: 30 as never } }, ctx))).toBeTruthy();
    // money only: a count would be credited once per visit under linear
    expect(err(() => checkSpec({ metrics: ["deals_won"], period: "last_7_days", attribution: { model: "linear" } }, ctx)).message).toMatch(/money/);
  });
});

describe("visit dimensions on page metrics", () => {
  it("says the dimension is a visit dimension and names metrics that take it", () => {
    for (const d of ["platform", "release", "os_version", "device_model"]) {
      const e = err(() => checkSpec({ metrics: ["pageviews"], dimensions: [d as never], period: "last_7_days" }, ctx));
      expect(e.message).toContain(`"${d}" can't be used with pageviews`);
      expect(e.hint ?? "").toMatch(/visit dimension.*\b(visits|visitors)\b/);
    }
  });
});

describe("periods", () => {
  it("are days in the project's time zone", () => {
    expect(resolvePeriod("last_7_days", "2026-11-16")).toEqual({ from: "2026-11-10", to: "2026-11-16" });
    expect(resolvePeriod("this_week", "2026-11-16")).toEqual({ from: "2026-11-16", to: "2026-11-16" }); // a Monday
    expect(resolvePeriod("last_week", "2026-11-16")).toEqual({ from: "2026-11-09", to: "2026-11-15" });
    expect(resolvePeriod("last_month", "2026-11-16")).toEqual({ from: "2026-10-01", to: "2026-10-31" });
  });
});

describe("checking a spec", () => {
  it("rejects an unknown metric and points to describe_data", () => {
    const e = err(() => checkSpec({ metrics: ["revenue_per_unicorn"], period: "last_7_days" }, ctx));
    expect(e.message).toMatch(/Unknown metric/);
    expect(e.hint).toMatch(/describe_data/);
  });
  it("asks for the conversion and lists the project's", () => {
    const e = err(() => checkSpec({ metrics: ["conversions"], period: "last_7_days" }, ctx));
    expect(e.message).toMatch(/needs a conversion/);
    expect(e.hint).toMatch(/demo, signup/);
  });
  it("won't mix data from different tables, and says how to split", () => {
    const e = err(() => checkSpec({ metrics: ["spend", "pageviews"], period: "last_7_days" }, ctx));
    expect(e.hint).toMatch(/spend \| pageviews/);
  });
  it("refuses a dimension the data doesn't have", () => {
    expect(err(() => checkSpec({ metrics: ["spend"], dimensions: ["landing_route"], period: "last_7_days" }, ctx)).message).toMatch(/can't be used/);
  });
  it("refuses data older than the project keeps, and suggests what fits", () => {
    const e = err(() => checkSpec({ metrics: ["pageviews"], period: "last_28_days" }, ctx));
    expect(e.message).toMatch(/keeps 30 days/);
    expect(e.hint).toMatch(/compare "none"|15 days/);
    expect(() => checkSpec({ metrics: ["pageviews"], period: "last_28_days", compare: "none" }, ctx)).not.toThrow();
    expect(() => checkSpec({ metrics: ["pageviews"], period: "last_28_days" }, { ...ctx, keepDays: 365 })).not.toThrow();
  });
});

describe("the builder", () => {
  it("binds every value as a parameter; nothing from the spec is pasted into SQL", () => {
    const evil = "x' OR 1=1 --";
    const r = checkSpec({ metrics: ["pageviews"], dimensions: ["route"], filters: [{ dimension: "path", value: evil }, { dimension: "country", op: "in", value: ["DE", "UA"] }], period: "last_7_days" }, ctx);
    const c = compile(r, "p1");
    expect(c.sql).not.toContain(evil);
    expect(Object.values(c.params)).toContain(evil);
    expect(c.sql).toContain("project_id = {project:String}");
    expect(c.sql).toMatch(/sumIf\(pageviews, day BETWEEN \{from:Date\}/);
    expect(c.sql).toMatch(/LIMIT 21/);
  });
  it("computes ratios from period totals", () => {
    const c = compile(checkSpec({ metrics: ["bounce_rate"], period: "last_7_days" }, ctx), "p1");
    expect(c.sql).toMatch(/\(sumIf\(bounces, [^)]+\)\) \/ nullIf\(\(sumIf\(entries/);
  });
});

describe("the rollup job", () => {
  it("binds conversion rules as parameters", () => {
    const { params, statements } = rollupStatements("p1", "2026-11-16", [{ key: "thanks", rule: { path: "/thank-you*" } }, { key: "demo", rule: { form: "demo" } }]);
    expect(params.cp0).toBe("/thank-you");
    expect(statements.join("\n")).not.toContain("/thank-you");
    expect(statements.filter(s => s.startsWith("DELETE"))).toHaveLength(8);
  });

  it("accepts filters written as a plain object", () => {
    const r = checkSpec({ metrics: ["pageviews"], filters: { device: "mobile", country: ["DE", "PL"] } as never, period: "last_7_days" }, ctx);
    expect(r.spec.filters).toEqual([{ dimension: "device", op: "eq", value: "mobile" }, { dimension: "country", op: "in", value: ["DE", "PL"] }]);
  });
});

describe("where a project's data starts", () => {
  it("says where the data starts when a period begins before it", () => {
    const c = { ...ctx, keepDays: 400, since: "2026-10-20" };
    expect(sinceNote({ from: "2026-06-01" }, c)).toBe("Data starts on 2026-10-20: days before it are empty, not zero.");
    expect(sinceNote({ from: "2026-10-20" }, c)).toBeUndefined();
    expect(sinceNote({ from: "2026-06-01" }, ctx)).toBeUndefined(); // no since, no note
  });
  it("says so when only the comparison period begins before the data", () => {
    const c = { ...ctx, keepDays: 400, since: "2026-10-20" };
    expect(sinceNote({ from: "2026-11-01" }, c, { from: "2026-10-13" })).toBe("Data starts on 2026-10-20: the comparison period has days before it, which are empty, not zero.");
    expect(sinceNote({ from: "2026-11-01" }, c, { from: "2026-10-20" })).toBeUndefined();
    // one note: the period's own says it all
    expect(sinceNote({ from: "2026-10-01" }, c, { from: "2026-09-01" })).toBe("Data starts on 2026-10-20: days before it are empty, not zero.");
    expect(sinceNote({ from: "2026-11-01" }, ctx, { from: "2026-06-01" })).toBeUndefined();
  });
  it("sinceOf is the creation day in the project's time zone minus 30 days", () => {
    // 23:30 UTC on the 19th is already the 20th in Kyiv (UTC+2 in November)
    expect(sinceOf("Europe/Kyiv", new Date("2026-11-19T23:30:00Z"))).toBe("2026-10-21");
    expect(sinceOf("UTC", new Date("2026-11-19T23:30:00Z"))).toBe("2026-10-20");
    // 01:00 UTC on the 20th is still the 19th in New York
    expect(sinceOf("America/New_York", new Date("2026-11-20T01:00:00Z"))).toBe("2026-10-20");
  });
  it("sinceOf is the project's data_from when it has one: a project that kept less before it moved to a longer history", () => {
    expect(sinceOf("Europe/Kyiv", new Date("2026-01-10T10:00:00Z"), "2026-10-22")).toBe("2026-10-22");
    expect(sinceOf("Europe/Kyiv", new Date("2026-01-10T10:00:00Z"), null)).toBe("2025-12-11");
  });
  it("a source's imported history moves where its data starts back, for its table only", () => {
    const c: ProjectContext = { ...ctx, keepDays: 400, since: "2026-10-20", sourceReach: { analytics: { from: "2024-01-01", importing: false }, search: { from: "2026-11-01", importing: false } } };
    expect(sinceFor(c, "analytics")).toBe("2024-01-01"); // GA4 history reaches before the project's start
    expect(sinceFor(c, "search")).toBe("2026-10-20"); // a reach after the start doesn't move it later
    expect(sinceFor(c, "sessions")).toBe("2026-10-20"); // the project's own visits start at `since`
    expect(sinceFor(c)).toBe("2026-10-20");
    expect(sinceFor({ ...ctx, sourceReach: c.sourceReach }, "analytics")).toBeUndefined(); // no since, no note
    // GA4 metrics over the imported year and against the one before: no note; the same days of visits: the note
    expect(sinceNote({ from: "2025-11-01" }, c, { from: "2024-11-01" }, "analytics")).toBeUndefined();
    expect(sinceNote({ from: "2023-11-01" }, c, undefined, "analytics")).toBe("Data starts on 2024-01-01: days before it are empty, not zero.");
    expect(sinceNote({ from: "2026-06-01" }, c, undefined, "sessions")).toBe("Data starts on 2026-10-20: days before it are empty, not zero.");
  });
  it("same_period_last_year over the project's own visits: a comparison before the data says so", () => {
    const c: ProjectContext = { ...ctx, keepDays: 400, since: "2026-01-10" };
    const r = checkSpec({ metrics: ["visits"], period: { from: "2026-11-01", to: "2026-11-15" }, compare: "same_period_last_year" }, c);
    expect(r.previous).toEqual({ from: "2025-11-01", to: "2025-11-15" });
    expect(sinceNote(r.period, c, r.previous, r.table)).toBe("Data starts on 2026-01-10: the comparison period has days before it, which are empty, not zero.");
  });
});

describe("history: how far back source metrics reach", () => {
  const reach: ProjectContext = { ...ctx, sourceReach: { analytics: { from: "2024-01-01", importing: false }, search: { from: "2025-07-20", importing: true } } };
  it("checkPeriod: a source's table reaches its history; without a table, the kept days", () => {
    expect(checkPeriod({ from: "2024-01-01", to: "2024-01-31" }, reach, "analytics")).toEqual({ from: "2024-01-01", to: "2024-01-31" });
    expect(() => checkPeriod({ from: "2024-01-01", to: "2024-01-31" }, reach)).toThrow(/keeps 30 days/);
    expect(() => checkPeriod({ from: "2023-12-31", to: "2024-01-31" }, reach, "analytics")).toThrow(/2024-01-01/);
    // a short history never takes away the kept days
    expect(checkPeriod("last_30_days", { ...ctx, sourceReach: { analytics: { from: "2026-11-10", importing: true } } }, "analytics").from).toBe("2026-10-18");
  });
  it("same_period_last_year: the same days a year before, the end of February kept in the month", () => {
    const r = checkSpec({ metrics: ["ga4_sessions"], period: { from: "2025-02-01", to: "2025-02-28" }, compare: "same_period_last_year" }, reach);
    expect(r.previous).toEqual({ from: "2024-02-01", to: "2024-02-29" });
    const leap = checkSpec({ metrics: ["ga4_sessions"], period: { from: "2025-02-01", to: "2026-02-28" }, compare: "same_period_last_year" }, { ...reach, sourceReach: { analytics: { from: "2020-01-01", importing: false } } });
    expect(leap.previous).toEqual({ from: "2024-02-01", to: "2025-02-28" });
  });
  it("the year before reads only its own days, not the year between", () => {
    const c = compile(checkSpec({ metrics: ["ga4_sessions"], period: { from: "2025-10-01", to: "2025-10-31" }, compare: "same_period_last_year" }, reach), "p1");
    expect(c.params).toMatchObject({ from: "2025-10-01", to: "2025-10-31", pfrom: "2024-10-01", pto: "2024-10-31" });
    expect(c.sql).toMatch(/WHERE project_id = \{project:String\} AND \(day BETWEEN \{from:Date\} AND \{to:Date\} OR day BETWEEN \{pfrom:Date\} AND \{pto:Date\}\)/);
  });
  it("sourceReachOf: GA4 reaches its three tables, Search Console its one; nothing in yet is no reach", () => {
    expect(sourceReachOf([
      { kind: "ga4", history_status: "running", history_reached: "2025-03-01" },
      { kind: "gsc", history_status: "done", history_reached: "2025-07-20" },
      { kind: "google_ads", history_status: null, history_reached: null },
    ])).toEqual({
      analytics: { from: "2025-03-01", importing: true }, analytics_pages: { from: "2025-03-01", importing: true }, analytics_geo: { from: "2025-03-01", importing: true },
      search: { from: "2025-07-20", importing: false },
    });
    expect(sourceReachOf([{ kind: "ga4", history_status: null, history_reached: null }])).toEqual({});
  });
  it("historyLine says each source's reach in one line", () => {
    expect(historyLine([
      { kind: "ga4", status: "connected", last_success_at: null, last_complete_day: null, history: { state: "done", from: "2021-03-14", target: "2021-03-14" } },
      { kind: "gsc", status: "connected", last_success_at: null, last_complete_day: null, history: { state: "importing", from: "2025-09-01", target: "2025-07-20" } },
    ], 30)).toBe("GA4 from 2021-03-14; Search Console back to 2025-09-01 so far (importing to 2025-07-20). Their metrics reach that far; your own visits and events, 30 days.");
    expect(historyLine([{ kind: "stripe", status: "connected", last_success_at: null, last_complete_day: null }], 30)).toBeUndefined();
  });
});

describe("history: review fixes", () => {
  const reach: ProjectContext = { ...ctx, sourceReach: { analytics: { from: "2020-01-01", importing: false }, analytics_geo: { from: "2020-01-01", importing: false }, analytics_pages: { from: "2020-01-01", importing: false } } };
  const src = (o: Partial<Parameters<typeof historyLine>[0][number]>) => ({ kind: "ga4", status: "connected", last_success_at: null, last_complete_day: null, ...o });
  it("historyLine skips disconnected sources and says each kind once", () => {
    expect(historyLine([
      src({ status: "disconnected", history: { state: "done", from: "2021-03-14", target: "2021-03-14" } }),
      src({ history: { state: "importing", from: "2025-09-01", target: "2021-03-14" } }),
      src({ history: { state: "done", from: "2022-01-01", target: "2022-01-01" } }),
    ], 30)).toBe("GA4 back to 2025-09-01 so far (importing to 2021-03-14). Their metrics reach that far; your own visits and events, 30 days.");
    expect(historyLine([src({ status: "disconnected", history: { state: "done", from: "2021-03-14", target: "2021-03-14" } })], 30)).toBeUndefined();
  });
  it("a second connection of a kind, skipped by the worker, has no say in the reach or the line", () => {
    expect(sourceReachOf([
      { kind: "ga4", history_status: "skipped", history_reached: "2026-01-01" },
      { kind: "ga4", history_status: "running", history_reached: "2025-03-01" },
    ]).analytics).toEqual({ from: "2025-03-01", importing: true });
    expect(historyLine([
      src({ history: { state: "skipped", from: null, target: null } }),
      src({ history: { state: "done", from: "2021-03-14", target: "2021-03-14" } }),
    ], 30)).toBe("GA4 from 2021-03-14. Their metrics reach that far; your own visits and events, 30 days.");
  });
  it("a failed backfill keeps its reach and says where it stopped", () => {
    const r = sourceReachOf([{ kind: "ga4", history_status: "failed", history_reached: "2025-03-01" }]);
    expect(r.analytics).toEqual({ from: "2025-03-01", importing: false, stopped: true });
    const failed = { ...ctx, sourceReach: r };
    expect(checkPeriod({ from: "2025-03-01", to: "2025-03-31" }, failed, "analytics").from).toBe("2025-03-01");
    expect(historyNote(failed, "analytics")).toBe("History import stopped at 2025-03-01; older days aren't here.");
    expect(historyLine([src({ history: { state: "failed", from: "2025-03-01", target: "2021-03-14" } })], 30))
      .toBe("GA4 stopped after errors; reached back to 2025-03-01. Their metrics reach that far; your own visits and events, 30 days.");
  });
  it("same_period_last_year: whole months keep their last day; other periods keep their length", () => {
    const week = checkSpec({ metrics: ["ga4_sessions"], period: { from: "2025-02-22", to: "2025-02-28" }, compare: "same_period_last_year" }, reach);
    expect(week.previous).toEqual({ from: "2024-02-22", to: "2024-02-28" });
    const month = checkSpec({ metrics: ["ga4_sessions"], period: { from: "2025-02-01", to: "2025-02-28" }, compare: "same_period_last_year" }, reach);
    expect(month.previous).toEqual({ from: "2024-02-01", to: "2024-02-29" });
  });
  it("sourceReachOf ignores a source whose history is of another property than the one chosen (a switch waiting for its purge)", () => {
    expect(sourceReachOf([{ kind: "ga4", history_status: "done", history_reached: "2022-01-01", choice: "properties/2", history_choice: "properties/1" }])).toEqual({});
    expect(sourceReachOf([{ kind: "gsc", history_status: "done", history_reached: "2025-07-20", choice: "sc-domain:a.io", history_choice: "sc-domain:a.io" }]).search).toEqual({ from: "2025-07-20", importing: false });
  });
  it("GA4 sessions by country or by page point at GA4's own tables, not at the tag's visits", () => {
    const geo = err(() => checkSpec({ metrics: ["ga4_sessions"], dimensions: ["country"], period: "last_7_days" }, ctx));
    expect(geo.hint).toMatch(/ga4_geo_sessions/);
    expect(geo.hint).not.toMatch(/visit dimension/);
    for (const d of ["route", "ga4_page"] as const) {
      const page = err(() => checkSpec({ metrics: ["ga4_sessions"], dimensions: [d], period: "last_7_days" }, ctx));
      expect(page.hint, d).toMatch(/ga4_pageviews/);
      expect(page.hint, d).not.toMatch(/visit dimension/);
    }
  });
  it("same_period_last_year by a date dimension: last year's dates are moved a year on, so they meet this year's rows", () => {
    const c = compile(checkSpec({ metrics: ["ga4_sessions"], dimensions: ["month"], period: { from: "2025-11-01", to: "2026-10-31" }, compare: "same_period_last_year" }, reach), "p1");
    expect(c.sql).toMatch(/if\(day BETWEEN \{pfrom:Date\} AND \{pto:Date\}, addYears\(toStartOfMonth\(day\), 1\), toStartOfMonth\(day\)\) AS d0/);
  });
});

describe("region and city", () => {
  const defs = { ...ctx, conversionDefs: [{ key: "demo", rule: { form: "demo" } }, { key: "signup", rule: { path: "/welcome" }, value: { fixed: { amount_micros: 5_000_000, currency: "usd" } } }] } satisfies ProjectContext;
  it("are read from visits grouped from raw events, with only the metrics that have a place", () => {
    expect(checkSpec({ metrics: ["visits", "pageviews", "conversions[demo]"], dimensions: ["city"], period: "last_7_days" }, defs).table).toBe("places");
    expect(checkSpec({ metrics: ["visits", "bounce_rate"], filters: { region: "UA-46" } as never, period: "last_7_days" }, defs).table).toBe("places");
    expect(checkSpec({ metrics: ["visits"], dimensions: ["country"], period: "last_7_days" }, defs).table).toBe("sessions");
    expect(placeMetrics()).toEqual(["visits", "visitors", "pageviews", "bounce_rate", "conversions[conversion]", "conversion_rate[conversion]", "conversion_value[conversion]"]);
    for (const x of METRICS.filter(m => m.place)) for (const name of x.place!.formula.match(/\b[a-z]\b/g) ?? []) expect(x.place!.aggs[name], `${x.key}: ${name}`).toBeDefined();
    expect([...PLACE_DIMS]).toEqual(["region", "city"]);
  });
  it("refuse another metric, naming those that work", () => {
    const e = err(() => checkSpec({ metrics: ["avg_engaged_time"], dimensions: ["city"], period: "last_7_days" }, defs));
    expect(e).toBeInstanceOf(SpecError);
    expect(e.message).toContain("visits, visitors, pageviews, bounce_rate, conversions[conversion], conversion_rate[conversion], conversion_value[conversion]");
    expect(err(() => checkSpec({ metrics: ["pageviews"], dimensions: ["city", "hostname"], period: "last_7_days" }, defs)).message).toMatch(/"hostname" can't be used with region or city/);
    expect(err(() => checkSpec({ metrics: ["pageviews"], dimensions: ["city"], cohort: "buyers", period: "last_7_days" }, defs)).message).toMatch(/cohort/);
    // the messages name the metrics they're about: visits and visitors by place take a cohort and every visit dimension
    const coh = err(() => checkSpec({ metrics: ["pageviews"], dimensions: ["city"], cohort: "buyers", period: "last_7_days" }, defs));
    expect(coh.message).toBe("By region or city, a cohort works with visits and visitors only, not pageviews.");
    expect(checkSpec({ metrics: ["visits"], dimensions: ["city"], cohort: "buyers", period: "last_7_days" }, defs).table).toBe("sessions");
    const host = err(() => checkSpec({ metrics: ["pageviews"], dimensions: ["city", "hostname"], period: "last_7_days" }, defs));
    expect(host.hint).toMatch(/^With pageviews, region and city combine with: day, /);
    expect(host.hint).toMatch(/Visits and visitors by region or city combine with every visit dimension\.$/);
    expect(err(() => checkSpec({ metrics: ["conversions[demo]"], dimensions: ["city"], period: "last_7_days" }, ctx)).message).toMatch(/conversion rules aren't loaded here/);
    expect(err(() => checkSpec({ metrics: ["visits"], dimensions: ["city"], in_project_currency: true, period: "last_7_days" }, { ...defs, currency: "EUR" })).message).toMatch(/no money to convert/);
  });
  it("resolve the asked conversion's rule, bound as parameters", () => {
    const r = checkSpec({ metrics: ["conversion_value[signup]"], dimensions: ["region"], filters: [{ dimension: "region", value: "ua-46" }], period: "last_7_days" }, defs);
    expect(r.conversionDef?.key).toBe("signup");
    const c = compile(r, "p1");
    expect(c.sql).not.toContain("/welcome");
    expect(Object.values(c.params)).toContain("/welcome");
    expect(c.sql).toMatch(/region_code = upper\(\{f0:String\}\)/);
    expect(c.sql).toMatch(/is_bot = 0 AND type NOT IN \('identify', 'group', 'set'\)/);
  });
  it("visits and visitors by place read the visits table, which has the places; with a raw-event metric they read places", () => {
    for (const metrics of [["visits"], ["visitors"], ["visits", "visitors"]]) {
      const r = checkSpec({ metrics, dimensions: ["city"], filters: { region: "lviv" } as never, period: "last_7_days" }, defs);
      expect(r.table, metrics.join()).toBe("sessions");
      const c = compile(r, "p1");
      expect(c.sql).toMatch(/FROM sessions\b/);
      expect(c.sql).not.toMatch(/FROM events/);
      expect(c.sql).toMatch(/region_code = upper\(\{f0:String\}\)/);
    }
    // one label expression, on both tables
    for (const k of PLACE_DIMS) expect(TABLES.sessions.dims[k], k).toBe(TABLES.places.dims[k]);
    // the visits table answers with its own dimensions too
    expect(checkSpec({ metrics: ["visits"], dimensions: ["city", "utm_campaign"], period: "last_7_days" }, defs).table).toBe("sessions");
    expect(checkSpec({ metrics: ["visits", "pageviews"], dimensions: ["city"], period: "last_7_days" }, defs).table).toBe("places");
    expect(checkSpec({ metrics: ["visits", "conversion_rate[demo]"], dimensions: ["city"], period: "last_7_days" }, defs).table).toBe("places");
  });
  it("label a city with its region and country, unless the region is empty or the city's own name", () => {
    expect(TABLES.places.dims.city).toContain("region");
    expect(TABLES.places.dims.region).not.toContain("city");
  });
  it("match a filter's bare name and label in any case", () => {
    const sql = compile(checkSpec({ metrics: ["visits"], filters: [{ dimension: "city", value: "lviv" }], period: "last_7_days" }, defs), "p1").sql;
    expect(sql).toMatch(/lower\(/);
  });
  it("read the first day with a place from a bounded range, one row at most", () => {
    const q = placesNoteQuery("p1", "2026-11-10", "2026-11-16");
    expect(q.query).toMatch(/day BETWEEN/);
    expect(q.query).toMatch(/LIMIT 1$/);
    expect(q.query).not.toMatch(/min\(|count\(/);
    expect(q.query_params).toMatchObject({ p: "p1", today: "2026-11-16" });
  });
  it("are listed among the dimensions of the metrics that take them, and described", () => {
    const d = describeCatalog();
    for (const k of ["visits", "pageviews", "conversions[conversion]"]) expect(d.metrics.find(x => x.key === k)?.dimensions, k).toEqual(expect.arrayContaining(["region", "city"]));
    expect(d.metrics.find(x => x.key === "avg_engaged_time")?.dimensions).not.toContain("city");
    for (const x of d.metrics) expect(new Set(x.dimensions).size, x.key).toBe(x.dimensions.length);
    for (const k of ["region", "city"]) expect(d.dimensions.find(x => x.key === k)?.definition, k).toMatch(/\(not set\)/);
  });
});

describe("one conversion per query", () => {
  it("refuses two conversions as the agent's mistake, with what to ask instead", () => {
    const e = err(() => compile(checkSpec({ metrics: ["conversions[demo]", "conversions[signup]"], dimensions: ["day"], period: "last_7_days" }, ctx), "p1"));
    expect(e).toBeInstanceOf(SpecError);
    expect(e.message).toBe("One conversion per query: demo and signup were asked together.");
    expect(e.hint).toMatch(/Ask for each conversion in its own query/);
    expect(e.hint).toMatch(/kind "funnel"/);
  });
  it("still takes several metrics of the same conversion", () => {
    expect(() => compile(checkSpec({ metrics: ["conversions[signup]", "conversion_value[signup]"], period: "last_7_days" }, ctx), "p1")).not.toThrow();
  });
});
