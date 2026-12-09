/**
 * Funnels, retention and paths on the local ClickHouse, with people whose visits are known in advance.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { computeCohort, findPeople, forgetPerson, previewForget, getLive, getPerson, getPulse, purgeErasures, reapplyErasures, runFunnel, runPaths, runRetention, type ConversionDef, type ProjectContext } from "../src/index.ts";

const project = `itp_${process.env.IT_RUN ?? Date.now()}`.replace(/[^a-z0-9_]/gi, "_");
const project2 = `${project}_2`; // a second project, for erasures in two projects at once
const today = "2026-11-16";
const defs: ConversionDef[] = [{ key: "demo", rule: { form: "demo", step: "submit" } }];
const ctx: ProjectContext = { projectId: project, today, keepDays: 30, conversions: ["demo"] };
const WEEKS = ["2026-10-26", "2026-11-02", "2026-11-09"]; // Mondays
// ClickHouse drops a row at day + retention_days counted from the real clock, so rows dated around a fixed `today`
// would vanish as the calendar moves on (on 2026-11-27 the first week's 30 days ran out). Keep test rows ~100 years;
// the window the queries use is still ctx.keepDays.
const KEEP_ROWS = 36500;
const addDays = (d: string, n: number) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

interface P { id: string; distinct: string; first: number; weeks: number[]; pages: string[]; demo: boolean }
// every second person visits from Lviv; the rest have no place
const LVIV = { country: "UA", region: "Lviv", region_code: "UA-46", city: "Lviv" };
const people: P[] = Array.from({ length: 60 }, (_, i) => {
  const first = i % 3;
  const weeks = [first, ...(i % 2 === 0 && first + 1 < 3 ? [first + 1] : []), ...(i % 4 === 0 && first + 2 < 3 ? [first + 2] : [])];
  const kind = i % 5;
  return { id: randomUUID(), distinct: `u${i}`, first, weeks, pages: kind === 0 ? ["/", "/pricing", "/demo"] : kind === 1 ? ["/", "/pricing"] : ["/"], demo: kind === 0 };
});
let ch: ClickHouseClient, stored = 0;

beforeAll(async () => {
  ch = createClient({ url: STACK.clickhouse });
  for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
    if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await ch.command({ query: st });
  const rows: Record<string, unknown>[] = [];
  let session = 1;
  const ev = (o: Record<string, unknown>) => rows.push({ project_id: project, event_id: randomUUID(), retention_days: KEEP_ROWS, sample_rate: 1, hostname: "example.com", ...o });
  for (const [i, p] of people.entries()) for (const w of p.weeks) {
    const place = i % 2 === 0 ? LVIV : {};
    const day = addDays(WEEKS[w], 2), s = session++;
    let t = Date.parse(day + "T09:00:00Z") + s * 1000;
    const ts = () => new Date((t += 10_000)).toISOString().replace("T", " ").replace("Z", "");
    for (const path of p.pages) ev({ day, ts: ts(), session_id: s, type: "pageview", path, route: path, distinct_id: p.distinct, person_id: p.id, consented: 1, ...place });
    if (p.demo) ev({ day, ts: ts(), session_id: s, type: "form", name: "submit", form_id: "demo", path: "/demo", route: "/demo", distinct_id: p.distinct, person_id: p.id, consented: 1 });
  }
  for (let a = 0; a < 40; a++) { // anonymous visits: counted in paths, not in people
    const day = addDays(WEEKS[2], 3), s = session++;
    let t = Date.parse(day + "T12:00:00Z") + s * 1000;
    const ts = () => new Date((t += 10_000)).toISOString().replace("T", " ").replace("Z", "");
    for (const path of ["/", "/blog/a"]) ev({ day, ts: ts(), session_id: s, type: "pageview", path, route: path, visitor_id: 9_000 + a });
  }
  await ch.insert({ table: "events", values: rows, format: "JSONEachRow" });
  stored = rows.length;
  await ch.insert({ table: "person_distinct_id", values: people.map(p => ({ project_id: project, distinct_id: p.distinct, person_id: p.id, version: 1, is_deleted: 0 })), format: "JSONEachRow" });
  await ch.insert({ table: "persons", values: people.map((p, i) => ({ project_id: project, person_id: p.id, created_at: "2026-10-28 09:00:00", last_seen_at: "2026-11-11 09:00:00",
    is_identified: 1, properties: JSON.stringify({ plan: i % 3 === 0 ? "pro" : "free", email: `u${i}@shop.io` }), version: 1, is_deleted: 0 })), format: "JSONEachRow" });
});
afterAll(async () => {
  for (const p of [project, project2]) for (const t of ["events", "sessions", "person_distinct_id", "persons", "cohort_people", "erasures", "src_revenue"]) await ch.command({ query: `DELETE FROM ${t} WHERE project_id = {p:String}`, query_params: { p } });
  await ch.close();
});

describe("person kinds", () => {
  it("a funnel counts people step by step, in order, within the window", async () => {
    const f = await runFunnel(ch, { kind: "funnel", steps: [{ page: "/" }, { page: "/pricing" }, { conversion: "demo" }], window_days: 7, period: "last_28_days" }, ctx, defs);
    expect(f.steps!.map(s => s.people)).toEqual([60, people.filter(p => p.pages.includes("/pricing")).length, people.filter(p => p.demo).length]);
    expect(f.steps![1].from_previous).toBeCloseTo(24 / 60, 6);
    expect(f.steps![2].median_seconds_from_previous).toBe(20); // /pricing → /demo → submit, 10 s apart
    expect(f.notes.join(" ")).toMatch(/% of the period's .* visits were by consented or identified people/);
  });

  it("a merge carries a person's old events to the surviving person", async () => {
    // u1 and u2 become one person: the funnel's first step drops by one
    const [a, b] = [people[1], people[2]];
    await ch.insert({ table: "person_distinct_id", values: [{ project_id: project, distinct_id: b.distinct, person_id: a.id, version: 2, is_deleted: 0 }], format: "JSONEachRow" });
    const f = await runFunnel(ch, { kind: "funnel", steps: [{ page: "/" }, { page: "/pricing" }], period: "last_28_days" }, ctx, defs);
    expect(f.steps![0].people).toBe(59);
    await ch.insert({ table: "person_distinct_id", values: [{ project_id: project, distinct_id: b.distinct, person_id: b.id, version: 3, is_deleted: 0 }], format: "JSONEachRow" });
  });

  it("retention: of people first seen each week, who came back later", async () => {
    const r = await runRetention(ch, { kind: "retention", unit: "week", intervals: 3, period: "last_28_days" }, ctx, defs);
    for (const c of r.cohorts) {
      const w = WEEKS.indexOf(c.cohort);
      const cohort = people.filter(p => p.first === w);
      expect(c.people).toBe(cohort.length);
      expect(c.retained[0]).toBe(1);
      for (let i = 1; i < 3; i++) {
        if (addDays(WEEKS[w], 7 * i) > today) { expect(c.retained[i]).toBeNull(); continue; } // the week hasn't started yet
        expect(c.retained[i]).toBeCloseTo(cohort.filter(p => p.weeks.includes(w + i)).length / cohort.length, 6);
      }
    }
    expect(r.cohorts.map(c => c.cohort)).toEqual(WEEKS);
  });

  it("paths after a page include visitors who haven't consented", async () => {
    const p = await runPaths(ch, { kind: "paths", start: { page: "/" }, depth: 2, period: "last_28_days" }, ctx, defs);
    const visits = (pages: string[]) => people.reduce((n, x) => n + (x.pages.join() === pages.join() ? x.weeks.length : 0), 0);
    const got = new Map(p.paths.map(x => [x.path, x.visits]));
    expect(got.get("/pricing → /demo")).toBe(visits(["/", "/pricing", "/demo"]));
    expect(got.get("/pricing")).toBe(visits(["/", "/pricing"]));
    expect(got.get("/blog/a")).toBe(40);
  });

  it("paths before a conversion", async () => {
    const p = await runPaths(ch, { kind: "paths", end: { conversion: "demo" }, depth: 3, period: "last_28_days" }, ctx, defs);
    expect(p.paths[0]).toEqual({ path: "/ → /pricing → /demo", visits: people.filter(x => x.demo).reduce((n, x) => n + x.weeks.length, 0) });
  });

  it("a funnel breaks down by city, read as \"<city>, <country>\"", async () => {
    const f = await runFunnel(ch, { kind: "funnel", steps: [{ page: "/" }, { page: "/pricing" }], period: "last_28_days", breakdown: "city" }, ctx, defs);
    const first = Object.fromEntries(f.breakdown!.map(b => [b.value, b.steps[0].people]));
    expect(first).toEqual({ "Lviv, UA": 30, "(not set)": 30 });
    const region = await runFunnel(ch, { kind: "funnel", steps: [{ page: "/" }, { page: "/pricing" }], period: "last_28_days", breakdown: "region" }, ctx, defs);
    expect(region.breakdown!.map(b => b.value).sort()).toEqual(["(not set)", "Lviv, UA"]);
  });

  it("get_person and find_people name no region or city", async () => {
    const a = JSON.stringify(await getPerson(ch, ctx, people[0].distinct));
    const l = JSON.stringify(await findPeople(ch, ctx, { did: { page: "/" }, period: "last_28_days", limit: 50 }, defs));
    for (const out of [a, l]) expect(out).not.toMatch(/Lviv|region|city|UA-46/);
  });

  it("get_person: one person's ids, properties, visits and latest events", async () => {
    const p = people[0];
    const a = await getPerson(ch, ctx, p.distinct);
    expect(a.person_id).toBe(p.id);
    expect(a.ids).toEqual([p.distinct]);
    expect(a.properties).toMatchObject({ plan: "pro", email: "u0@shop.io" });
    expect(a.visits_in_kept_window).toBe(p.weeks.length);
    expect(a.recent_events.length).toBe(p.weeks.length * (p.pages.length + (p.demo ? 1 : 0)));
    await expect(getPerson(ch, ctx, "nobody")).rejects.toThrow(/No person/);
  });

  it("find_people: who opened /pricing, and only the pro ones", async () => {
    const all = await findPeople(ch, ctx, { did: { page: "/pricing" }, period: "last_28_days" }, defs);
    expect(all.count).toBe(people.filter(p => p.pages.includes("/pricing")).length);
    const pro = await findPeople(ch, ctx, { did: { page: "/pricing" }, property: { key: "plan", value: "pro" }, period: "last_28_days", limit: 50 }, defs);
    expect(pro.count).toBe(people.filter((p, i) => p.pages.includes("/pricing") && i % 3 === 0).length);
    expect(pro.people.every(x => x.properties.plan === "pro")).toBe(true);
    const twice = await findPeople(ch, ctx, { did: { page: "/pricing" }, min_times: 2, period: "last_28_days" }, defs);
    expect(twice.count).toBe(people.filter(p => p.pages.includes("/pricing") && p.weeks.length >= 2).length);
    const noDemo = await findPeople(ch, ctx, { did: { page: "/pricing" }, did_not: { conversion: "demo" }, period: "last_28_days" }, defs);
    expect(noDemo.count).toBe(people.filter(p => p.pages.includes("/pricing") && !p.demo).length);
  });

  it("get_live: visitors in the last five minutes", async () => {
    const now = new Date();
    const ts = new Date(now.getTime() - 60_000).toISOString().replace("T", " ").replace("Z", "");
    await ch.insert({ table: "events", values: [1, 2].map(n => ({ project_id: project, event_id: randomUUID(), day: today, ts, session_id: 900_000 + n, visitor_id: 77 + n, type: "pageview", path: "/live", route: "/live", channel: "Direct", retention_days: KEEP_ROWS, sample_rate: 1 })), format: "JSONEachRow" });
    // a visit whose consent came after its page view (Shopify's answer reaches the tag late): one visitor, not two
    const base = { project_id: project, day: today, ts, session_id: 900_003, path: "/late", route: "/late", channel: "Direct", retention_days: KEEP_ROWS, sample_rate: 1 };
    await ch.insert({ table: "events", values: [
      { ...base, event_id: randomUUID(), type: "pageview", visitor_id: 80 },
      { ...base, event_id: randomUUID(), type: "leave", visitor_id: 81, distinct_id: "late-device", person_id: randomUUID(), consented: 1 },
    ], format: "JSONEachRow" });
    const l = await getLive(ch, ctx, now);
    expect(l.visitors_now).toBe(3);
    expect(l.pages[0]).toEqual({ route: "/live", visitors: 2 });
  });
});

describe("the project page's lines", () => {
  it("visitors now, visits today and the events stored in the kept window", async () => {
    // after get_live above: three visits today, a minute ago
    const p = await getPulse(ch, ctx, new Date());
    expect(p).toEqual({ visitors_now: 3, visits_today: 3, events_stored: stored + 4, keep_days: 30 });
  });
});

describe("cohorts and erasure", () => {
  const pricing = people.filter(p => p.pages.includes("/pricing"));
  const at = new Date("2026-11-16T12:00:00Z");

  it("a cohort is computed once and read back by find_people, alone or with a property", async () => {
    const c = await computeCohort(ch, ctx, "saw_pricing", { did: { page: "/pricing" }, period: "last_28_days" }, defs, at);
    expect(c).toEqual({ computed_at: "2026-11-16 12:00:00", size: pricing.length });
    const all = await findPeople(ch, ctx, { period: "last_28_days", limit: 50 }, defs, { key: "saw_pricing", computed_at: c.computed_at });
    expect(all.count).toBe(pricing.length);
    expect(all.cohort).toBe("saw_pricing");
    const pro = await findPeople(ch, ctx, { property: { key: "plan", value: "pro" }, period: "last_28_days" }, defs, { key: "saw_pricing", computed_at: c.computed_at });
    expect(pro.count).toBe(pricing.filter(p => people.indexOf(p) % 3 === 0).length);
    // computed again later: only the new rows count
    const again = await computeCohort(ch, ctx, "saw_pricing", { did: { page: "/pricing" }, min_times: 2, period: "last_28_days" }, defs, new Date(at.getTime() + 60_000));
    expect(again.size).toBe(pricing.filter(p => p.weeks.length >= 2).length);
    expect((await findPeople(ch, ctx, { period: "last_28_days" }, defs, { key: "saw_pricing", computed_at: again.computed_at })).count).toBe(again.size);
    await expect(computeCohort(ch, ctx, "x", { period: "last_7_days" }, defs)).rejects.toThrow(/needs what the people did/);
  });

  it("previewForget: says who and how much would go, and writes nothing", async () => {
    const p = people[0];
    const n = async () => Number(((await (await ch.query({ query: "SELECT count() AS n FROM events WHERE project_id = {p:String} AND (person_id = toUUID({id:String}) OR distinct_id = {d:String})", query_params: { p: project, id: p.id, d: p.distinct }, format: "JSON" })).json()) as { data: { n: string }[] }).data[0].n);
    // an id already marked deleted still points to them: forgetPerson erases it too, so the preview counts it
    await ch.insert({ table: "person_distinct_id", values: [{ project_id: project, distinct_id: `${p.distinct}-old-phone`, person_id: p.id, version: 2, is_deleted: 1 }], format: "JSONEachRow" });
    const v = await previewForget(ch, ctx, p.distinct);
    expect(v).toEqual({ person: p.id, ids: 2, events: await n() });
    expect(v!.events).toBeGreaterThan(0);
    expect(await previewForget(ch, ctx, randomUUID())).toBeNull();
    expect(await previewForget(ch, ctx, "nobody-here")).toBeNull();
    await expect(getPerson(ch, ctx, p.id)).resolves.toBeDefined();
  });

  it("forget_person: the person is gone from every answer at once, and from storage after the purge", async () => {
    const p = people[0]; // saw /pricing and asked for a demo
    const before = await runFunnel(ch, { kind: "funnel", steps: [{ page: "/" }, { page: "/pricing" }], period: "last_28_days" }, ctx, defs);
    const pre = await previewForget(ch, ctx, p.distinct);
    const f = await forgetPerson(ch, ctx, p.distinct, at);
    expect(f).toMatchObject({ forgotten: p.id, ids: 2 }); // their id and the old one the preview test added
    expect(f.ids).toBe(pre!.ids); // the preview and the erase agree
    await expect(getPerson(ch, ctx, p.distinct)).rejects.toThrow(/No person/);
    await expect(getPerson(ch, ctx, p.id)).rejects.toThrow(/No person/);
    await expect(forgetPerson(ch, ctx, p.id, at)).rejects.toThrow(/No person/);
    expect((await findPeople(ch, ctx, { did: { page: "/pricing" }, period: "last_28_days", limit: 50 }, defs)).count).toBe(pricing.length - 1);
    const after = await runFunnel(ch, { kind: "funnel", steps: [{ page: "/" }, { page: "/pricing" }], period: "last_28_days" }, ctx, defs);
    expect(after.steps![0].people).toBe(before.steps![0].people - 1);

    // an ingest that still had them cached writes them again: still left out
    await ch.insert({ table: "persons", format: "JSONEachRow", values: [{ project_id: project, person_id: p.id, created_at: "2026-10-28 09:00:00", last_seen_at: "2026-11-16 09:00:00", is_identified: 1, properties: "{}", version: Number.MAX_SAFE_INTEGER, is_deleted: 0 }] });
    await expect(getPerson(ch, ctx, p.id)).rejects.toThrow(/No person/);

    const count = async () => Number(((await (await ch.query({ query: "SELECT count() AS n FROM events WHERE project_id = {p:String} AND (person_id = toUUID({id:String}) OR distinct_id = {d:String})", query_params: { p: project, id: p.id, d: p.distinct }, format: "JSON" })).json()) as { data: { n: string }[] }).data[0].n);
    expect(await count()).toBeGreaterThan(0);
    expect((await purgeErasures(ch, new Date(at.getTime() + 1000))).purged).toBeGreaterThanOrEqual(1);
    expect(await count()).toBe(0);
    // a revenue source's re-pull (a Shopify order's __na) never brings their id back: it's redacted
    const red = await (await ch.query({ query: "SELECT value FROM revenue_redactions FINAL WHERE project_id = {p:String} AND kind = 'distinct'", query_params: { p: project }, format: "JSONEachRow" })).json<{ value: string }>();
    expect(red.map(r => r.value)).toContain(p.distinct);
    const left = await ch.query({ query: "SELECT count() AS n FROM persons WHERE project_id = {p:String} AND person_id = toUUID({id:String})", query_params: { p: project, id: p.id }, format: "JSON" });
    expect(Number(((await left.json()) as { data: { n: string }[] }).data[0].n)).toBe(0);
    expect((await purgeErasures(ch, new Date(at.getTime() + 2000))).purged).toBe(0);

    // a restore brings the rows back; the ledger applies the erasure again: hidden at once, purged again
    await ch.insert({ table: "persons", format: "JSONEachRow", values: [{ project_id: project, person_id: p.id, created_at: "2026-10-28 09:00:00", last_seen_at: "2026-11-16 09:00:00", is_identified: 1, properties: "{}", version: 1, is_deleted: 0 }] });
    await ch.command({ query: "ALTER TABLE erasures DELETE WHERE project_id = {p:String}", query_params: { p: project }, clickhouse_settings: { mutations_sync: "1" } }); // the backup predates the erasure
    await expect(getPerson(ch, ctx, p.id)).resolves.toBeTruthy();
    expect(await reapplyErasures(ch, [{ projectId: project, personId: p.id, requestedAt: at }], new Date(at.getTime() + 3000))).toEqual({ reapplied: 1 });
    await expect(getPerson(ch, ctx, p.id)).rejects.toThrow(/No person/);
    expect((await purgeErasures(ch, new Date(at.getTime() + 4000))).people).toEqual([{ projectId: project, personId: p.id }]);
  });

  it("a purge whose clock is behind the erasure's still marks it done: the done row is the newer version", async () => {
    const S = { id: randomUUID(), distinct: "na-S" };
    await ch.insert({ table: "person_distinct_id", format: "JSONEachRow", values: [{ project_id: project, distinct_id: S.distinct, person_id: S.id, version: 1, is_deleted: 0 }] });
    await forgetPerson(ch, ctx, S.distinct, new Date(at.getTime() + 60_000)); // the API's clock, a minute ahead of the worker's
    const first = await purgeErasures(ch, new Date(at.getTime() + 5000));
    expect(first.people.map(x => x.personId)).toContain(S.id);
    expect((await purgeErasures(ch, new Date(at.getTime() + 6000))).people.map(x => x.personId)).not.toContain(S.id);
  });

  // the client, writing down every statement it sends (and dropping the ones `skip` matches, as a delete that did nothing)
  const spying = (seen: string[], skip?: RegExp) => new Proxy(ch, { get: (t, k) => {
    if (k === "command") return (p: { query: string }) => { seen.push(p.query); return skip?.test(p.query) ? Promise.resolve() : t.command(p as never); };
    if (k === "insert") return (p: { table: string }) => { seen.push(`INSERT INTO ${p.table}`); return t.insert(p as never); };
    const v = Reflect.get(t, k); return typeof v === "function" ? v.bind(t) : v;
  } });
  // rows on disk, masked or not: a lightweight delete only hides them until the part is rewritten
  const onDisk = async (table: string, where: string, query_params: Record<string, unknown>) => Number(((await (await ch.query({
    query: `SELECT count() AS n FROM ${table} WHERE ${where} SETTINGS apply_deleted_mask = 0`, query_params, format: "JSON" })).json()) as { data: { n: string }[] }).data[0].n);
  const someone = async (projectId: string, distinct: string, session: number, day = "2026-11-10") => {
    const id = randomUUID(), ts = `${day} 10:00:00.000`;
    await ch.insert({ table: "events", format: "JSONEachRow", values: [{ project_id: projectId, event_id: randomUUID(), retention_days: KEEP_ROWS, sample_rate: 1, hostname: "example.com",
      day, ts, session_id: session, type: "pageview", path: "/", route: "/", distinct_id: distinct, person_id: id, consented: 1 }] });
    await ch.insert({ table: "persons", format: "JSONEachRow", values: [{ project_id: projectId, person_id: id, created_at: ts, last_seen_at: ts, is_identified: 1, properties: "{}", version: 1, is_deleted: 0 }] });
    await ch.insert({ table: "person_distinct_id", format: "JSONEachRow", values: [{ project_id: projectId, distinct_id: distinct, person_id: id, version: 1, is_deleted: 0 }] });
    await ch.insert({ table: "cohort_people", format: "JSONEachRow", values: [{ project_id: projectId, cohort_key: "batch", person_id: id, computed_at: "2026-11-16 12:00:00" }] });
    await ch.insert({ table: "src_revenue", format: "JSONEachRow", values: [{ project_id: projectId, source: "stripe", ref_id: `o-${distinct}`, at: ts, day, kind: "payment", status: "paid",
      amount_micros: 1_000_000, currency: "EUR", distinct_id: distinct, synced_at: "2026-11-16 12:00:00", retention_days: KEEP_ROWS }] });
    return { projectId, id, distinct };
  };
  type Who = Awaited<ReturnType<typeof someone>>;
  const where: Record<string, string> = {
    events: "project_id = {p:String} AND (person_id = toUUID({id:String}) OR distinct_id = {d:String})",
    sessions: "project_id = {p:String} AND person_id = toUUID({id:String})",
    persons: "project_id = {p:String} AND person_id = toUUID({id:String})",
    person_distinct_id: "project_id = {p:String} AND person_id = toUUID({id:String})",
    cohort_people: "project_id = {p:String} AND person_id = toUUID({id:String})",
    src_revenue: "project_id = {p:String} AND distinct_id = {d:String}",
  };
  const rowsOf = async (w: Who) => Object.fromEntries(await Promise.all(Object.entries(where).map(async ([t, q]) => [t, await onDisk(t, q, { p: w.projectId, id: w.id, d: w.distinct })] as const)));
  const pending = async (w: Who) => (await (await ch.query({ query: "SELECT done FROM erasures FINAL WHERE project_id = {p:String} AND kind = 'person' AND subject = {s:String}",
    query_params: { p: w.projectId, s: w.id }, format: "JSONEachRow" })).json<{ done: number }>())[0]?.done === 0;

  it("two people in two projects go in one pass: one lightweight delete per table, and the rows are gone from disk", async () => {
    const t0 = new Date(at.getTime() + 10_000);
    const X = await someone(project, "na-X", 900_001), Y = await someone(project2, "na-Y", 900_002);
    const K1 = await someone(project, "na-K1", 900_003, "2026-11-09"), K2 = await someone(project2, "na-K2", 900_004, "2026-11-09"); // stay, on a day no erased person has
    await forgetPerson(ch, ctx, X.distinct, t0);
    await forgetPerson(ch, { ...ctx, projectId: project2 }, Y.distinct, t0);
    for (const w of [X, Y]) expect(Object.values(await rowsOf(w)).every(n => n > 0)).toBe(true);

    const seen: string[] = [];
    const r = await purgeErasures(spying(seen), new Date(t0.getTime() + 1000));
    expect(r.people).toEqual(expect.arrayContaining([{ projectId: project, personId: X.id }, { projectId: project2, personId: Y.id }]));
    expect(r.purged).toBe(r.people.length);
    // exactly the erased people's days: the kept people's day isn't among them
    const mine = r.days.filter(d => d.projectId === project || d.projectId === project2);
    expect(mine).toHaveLength(2);
    expect(mine).toEqual(expect.arrayContaining([{ projectId: project, day: "2026-11-10" }, { projectId: project2, day: "2026-11-10" }]));
    // one statement per table for the whole batch, never the per-person mutation
    expect(seen.filter(q => q.startsWith("DELETE FROM")).map(q => q.split(" ")[2]).sort()).toEqual(Object.keys(where).sort());
    expect(seen.filter(q => /^ALTER TABLE \w+ DELETE/.test(q))).toEqual([]);
    expect(seen.filter(q => /APPLY DELETED MASK/.test(q)).length).toBe(Object.keys(where).length);
    // physically gone, not only masked; the others' rows stay
    for (const w of [X, Y]) expect(await rowsOf(w)).toEqual(Object.fromEntries(Object.keys(where).map(t => [t, 0])));
    for (const w of [K1, K2]) expect(Object.values(await rowsOf(w)).every(n => n > 0)).toBe(true);
    for (const w of [X, Y]) expect(await pending(w)).toBe(false);
    const red = await (await ch.query({ query: "SELECT project_id, value FROM revenue_redactions FINAL WHERE project_id IN ({a:String}, {b:String}) AND kind = 'distinct'",
      query_params: { a: project, b: project2 }, format: "JSONEachRow" })).json<{ project_id: string; value: string }>();
    expect(red).toEqual(expect.arrayContaining([{ project_id: project, value: X.distinct }, { project_id: project2, value: Y.distinct }]));
  });

  it("a delete that leaves rows behind fails the run, and the erasure stays pending for the next one", async () => {
    const t0 = new Date(at.getTime() + 20_000);
    const Z = await someone(project2, "na-Z", 900_005);
    await forgetPerson(ch, { ...ctx, projectId: project2 }, Z.distinct, t0);
    await expect(purgeErasures(spying([], /^DELETE FROM persons /), new Date(t0.getTime() + 1000))).rejects.toThrow(/persons/);
    expect(await pending(Z)).toBe(true);
    expect((await purgeErasures(ch, new Date(t0.getTime() + 2000))).people).toEqual([{ projectId: project2, personId: Z.id }]);
    expect((await rowsOf(Z)).persons).toBe(0);
    expect(await pending(Z)).toBe(false);
  });

  it("a run that fails after the deletes keeps the ids for the retry: redactions first, the ids last", async () => {
    const t0 = new Date(at.getTime() + 25_000);
    const W = await someone(project2, "na-W", 900_006);
    // an event with their id and no person (before the id was tied to them)
    await ch.insert({ table: "events", format: "JSONEachRow", values: [{ project_id: project2, event_id: randomUUID(), retention_days: KEEP_ROWS, sample_rate: 1, hostname: "example.com",
      day: "2026-11-10", ts: "2026-11-10 11:00:00.000", session_id: 900_007, type: "pageview", path: "/", route: "/", distinct_id: W.distinct, person_id: "00000000-0000-0000-0000-000000000000", consented: 1 }] });
    await forgetPerson(ch, { ...ctx, projectId: project2 }, W.distinct, t0);
    const redacted = async () => (await (await ch.query({ query: "SELECT value FROM revenue_redactions FINAL WHERE project_id = {p:String} AND kind = 'distinct'",
      query_params: { p: project2 }, format: "JSONEachRow" })).json<{ value: string }>()).map(r => r.value);
    await expect(purgeErasures(spying([], /^DELETE FROM src_revenue /), new Date(t0.getTime() + 1000))).rejects.toThrow(/src_revenue/);
    expect(await pending(W)).toBe(true);
    expect((await rowsOf(W)).person_distinct_id).toBeGreaterThan(0); // still there for the retry to read
    expect(await redacted()).toContain(W.distinct);
    // the failed run already took the events off the disk, so the retry finds no days: the known gap (a crash or a retry
    // loses those days' rebuild), pinned here so a change to it is a decision
    const retry = await purgeErasures(ch, new Date(t0.getTime() + 2000));
    expect(retry.people).toEqual([{ projectId: project2, personId: W.id }]);
    expect(retry.days).toEqual([]);
    expect(await rowsOf(W)).toEqual(Object.fromEntries(Object.keys(where).map(t => [t, 0])));
    expect(await onDisk("events", "project_id = {p:String} AND distinct_id = {d:String}", { p: project2, d: W.distinct })).toBe(0);
    expect(await redacted()).toContain(W.distinct);
    expect(await pending(W)).toBe(false);
  });

  it("nothing pending: no statement at all", async () => {
    const seen: string[] = [];
    expect(await purgeErasures(spying(seen), new Date(at.getTime() + 30_000))).toEqual({ purged: 0, people: [], days: [] });
    expect(seen).toEqual([]);
  });
});

describe("server and CDP events", () => {
  it("are the person's events in every person read, never a visit; a crawler stays out", async () => {
    const p = people[7]; // visits "/" only, never /pricing
    const base = { project_id: project, retention_days: KEEP_ROWS, sample_rate: 1, distinct_id: p.distinct, person_id: p.id, consented: 1, is_bot: 1, day: "2026-11-15" };
    await ch.insert({ table: "events", format: "JSONEachRow", values: [
      // from the site's CDP (POST /cdp): an event and a group, each its own "session", from the Server sender
      { ...base, event_id: randomUUID(), ts: "2026-11-15 10:00:00.000", session_id: 960_001, type: "custom", name: "plan_upgraded", path: "/", route: "/", bot_name: "Server", channel: "Server" },
      { ...base, event_id: randomUUID(), ts: "2026-11-15 10:01:00.000", session_id: 960_002, type: "group", path: "/", route: "/", bot_name: "Server", channel: "Server", group_keys: { company: "acme" } },
      // a crawler that somehow carried the person's id: still no one's event
      { ...base, event_id: randomUUID(), ts: "2026-11-15 10:02:00.000", session_id: 960_003, type: "pageview", path: "/crawled", route: "/crawled", bot_name: "Googlebot" },
    ] });
    const got = await getPerson(ch, ctx, p.distinct);
    expect(got.recent_events.map(e => e.name)).toContain("plan_upgraded");
    expect(got.recent_events.map(e => e.path)).not.toContain("/crawled");
    expect(got.groups).toEqual({ company: "acme" });
    expect(got.visits_in_kept_window).toBe(p.weeks.length); // the two server rows are no visits
    const found = await findPeople(ch, ctx, { did: { event: "plan_upgraded" }, period: "last_28_days" }, defs);
    expect(found.count).toBe(1);
    const f = await runFunnel(ch, { kind: "funnel", steps: [{ page: "/" }, { event: "plan_upgraded" }], window_days: 30, period: "last_28_days" }, ctx, defs);
    expect(f.steps![1].people).toBe(1);
  });
});
