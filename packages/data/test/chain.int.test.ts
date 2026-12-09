/**
 * The AI chain (spec §5): AI assistant visits split by whether the same assistant's live fetch came within the
 * 30 minutes before, with conversions and money per level. Raw `crawl` rows and visits in, `aiChain` out, each case on a
 * day of its own so one case's fetch can't reach another's visit.
 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { aiChain, AI_CHAIN_ON_REQUEST, CHAIN_WINDOW_MS, getDashboard, getDashboardDetail, runQuery, type AiChain, type ConversionDef, type ProjectContext } from "../src/index.ts";

const project = `it_chain_${process.env.IT_RUN ?? Date.now()}`.replace(/[^a-z0-9_]/gi, "_");
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
// days relative to today, so the rows stay inside what the project keeps whenever the test runs
const TODAY = new Date().toISOString().slice(0, 10), day = (k: number) => addDays(TODAY, -k);
const A = day(12), B = day(11), C = day(10), D = day(9), E = day(8), F = day(7), F1 = day(6), G = day(5), H = day(4), I = day(3);
// heard_from: J an organic visitor, K a fetched_page one, L the rest; M: an amount without an exchange rate
const J = day(2), K = day(1), L = day(13), M = day(14);
// a buyer with an order and two Stripe payments: N the order is the first payment, O the second, Q its value isn't the amount
const N = day(15), O = day(16), Q = day(17);
// R, S: a Stripe-only payment on a Google visit's day, then an order and its copy on a ChatGPT visit's; T: an order with
// no currency; U: an order paid another way, a Stripe payment a day before
const R = [day(19), day(18)], S = [day(21), day(20)], T = day(22), U = [day(24), day(23)];
const P4 = randomUUID(), PJ = randomUUID(), PK = randomUUID(), PS = randomUUID(), PT = randomUUID(), PF = randomUUID(), PE = randomUUID(), PB = randomUUID();
const defs: ConversionDef[] = [{ key: "demo", rule: { form: "demo", step: "submit" } }, { key: "purchase", rule: { order: true }, value: { from: "event" } }];
const ctx: ProjectContext = { projectId: project, today: TODAY, keepDays: 30, conversions: defs.map(d => d.key), currency: "EUR" };
const NOTE = "Levels show visits that followed an assistant's fetch in time, not proof the answer caused the visit. Most fetches lead to no visit.";
// a currency no one else's rates use (fx.int uses XTS, query.int XBA), and one with no rate at all
const CUR = "XBB", NO_RATE = "XBD";

/** "YYYY-MM-DD HH:MM:SS.mmm" in UTC, `plusMs` after the given time. */
const at = (d: string, hms: string, plusMs = 0) => new Date(Date.parse(`${d}T${hms}Z`) + plusMs).toISOString().replace("T", " ").replace("Z", "");
const crawl = (d: string, hms: string, route: string, o: { bot?: string; owner?: string; source?: string; purpose?: string; verified?: string } = {}) => ({
  project_id: project, event_id: randomUUID(), day: d, ts: at(d, hms), received_at: at(d, hms), type: "crawl", is_bot: 1,
  bot_name: o.bot ?? "ChatGPT-User", bot_owner: o.owner ?? "openai", bot_purpose: o.purpose ?? "user_fetch", bot_verified: o.verified ?? "verified", bot_sender: "cloudflare",
  ai_source: o.source ?? "chatgpt", route, path: route, status: 200, retention_days: 36500, sample_rate: 1,
});
let sid = 0;
/** One visit: a page view at `hms` entering `route`, and an order a minute later when it has one. */
const visit = (d: string, hms: string, route: string, o: { source?: string; channel?: string; order?: number; currency?: string; distinct?: string; person?: string } = {}) => {
  const session = ++sid;
  const common = {
    project_id: project, day: d, session_id: session, visitor_id: 1_000 + session, consented: o.distinct ? 1 : 0, distinct_id: o.distinct ?? "", ...(o.person ? { person_id: o.person } : {}),
    hostname: "example.com", channel: o.channel ?? "AI assistants", ai_source: o.channel && o.channel !== "AI assistants" ? "" : (o.source ?? "chatgpt"),
    device: "desktop", country: "DE", retention_days: 36500, sample_rate: 1,
  };
  return [
    { ...common, event_id: randomUUID(), ts: at(d, hms), type: "pageview", path: route, route },
    ...(o.order ? [{ ...common, event_id: randomUUID(), ts: at(d, hms, 60_000), type: "order", value_micros: o.order, currency: o.currency ?? "EUR", order_ref: `o${session}`, path: "/thanks", route: "/thanks" }] : []),
  ];
};
/**
 * What a person said about where they heard of the site, as the edge stores it: in `visit` (one of its rows, whose
 * channel it carries), else a visit of its own from Google; `server`: sent to /s, its own session.
 */
type Visit = { session_id: number; channel: string; ai_source: string };
const heard = (d: string, hms: string, answer: string, ai: string, o: { visit?: Visit; distinct?: string; person?: string; server?: boolean } = {}) => {
  const session = o.visit?.session_id ?? ++sid;
  return {
    project_id: project, event_id: randomUUID(), day: d, ts: at(d, hms), type: "custom", name: "heard_from", props: { answer, heard_ai: ai },
    session_id: session, visitor_id: 1_000 + session, consented: o.distinct ? 1 : 0, distinct_id: o.distinct ?? "", ...(o.person ? { person_id: o.person } : {}),
    ...(o.server ? { is_bot: 1, bot_name: "Server", channel: "Server" } : { hostname: "example.com", channel: o.visit?.channel ?? "Organic search", ai_source: o.visit?.ai_source ?? "" }),
    path: "/", route: "/", retention_days: 36500, sample_rate: 1,
  };
};
const payment = (d: string, hms: string, amount: number, o: { distinct?: string; currency?: string; status?: string; source?: string; kind?: string } = {}) => ({
  project_id: project, source: o.source ?? "stripe", ref_id: randomUUID(), at: at(d, hms), day: d, kind: o.kind ?? "payment", status: o.status ?? "succeeded",
  amount_micros: amount, currency: o.currency ?? "EUR", product: "", session_id: 0, distinct_id: o.distinct ?? "", landing_route: "", utm_source: "", utm_campaign: "",
  synced_at: at(d, "12:00:00").slice(0, 19), retention_days: 36500,
});

const events: object[] = [
  // A: ChatGPT fetched /pricing, five minutes later a ChatGPT visit entered /pricing and ordered for 49
  crawl(A, "10:00:00", "/pricing"), ...visit(A, "10:05:00", "/pricing", { order: 49_000_000 }),
  // B: the same fetch, the visit entered /
  crawl(B, "10:00:00", "/pricing"), ...visit(B, "10:05:00", "/"),
  // C: the fetch an hour before the visit
  crawl(C, "09:00:00", "/pricing"), ...visit(C, "10:05:00", "/pricing"),
  // D: Claude fetched, a ChatGPT visit came
  crawl(D, "10:00:00", "/pricing", { bot: "Claude-User", owner: "anthropic", source: "claude" }), ...visit(D, "10:05:00", "/pricing"),
  // E: an unverified fetch, and a training crawl, before a ChatGPT visit
  crawl(E, "10:00:00", "/pricing", { verified: "unverified" }), crawl(E, "10:01:00", "/pricing", { bot: "GPTBot", purpose: "training" }), ...visit(E, "10:05:00", "/pricing"),
  // F → F1: the fetch before midnight, the visit after it
  crawl(F, "23:50:00", "/pricing"), ...visit(F1, "00:10:00", "/pricing"),
  // G: the window's edges, exactly 30 minutes (an unknown fetch, which counts) and a millisecond more
  crawl(G, "09:35:00", "/a", { verified: "unknown" }), ...visit(G, "10:05:00", "/a"),
  crawl(G, "09:34:59.999", "/b", { bot: "Perplexity-User", owner: "perplexity", source: "perplexity" }), ...visit(G, "10:05:00", "/b", { source: "perplexity" }),
  // H: money. p1 fetched, visited and ordered for 49 (Stripe has the same 49); p2 came direct, then from Perplexity,
  // and paid in Stripe only; p3 came direct and paid
  crawl(H, "10:00:00", "/pricing"), ...visit(H, "10:05:00", "/pricing", { order: 49_000_000, distinct: "p1" }),
  ...visit(H, "09:00:00", "/", { channel: "Direct", distinct: "p2" }), ...visit(H, "11:00:00", "/", { source: "perplexity", distinct: "p2" }),
  ...visit(H, "12:00:00", "/", { channel: "Direct", distinct: "p3" }),
  // I: p4 came from ChatGPT and paid in Stripe, then asked to be forgotten
  ...visit(I, "10:00:00", "/", { distinct: "p4", person: P4 }),
  // M: a ChatGPT visit ordered in a currency without a rate
  ...visit(M, "10:00:00", "/", { order: 10_000_000, currency: NO_RATE }),
];
// J: hj came from Google, said "ChatGPT" and ordered for 30
const organic = visit(J, "10:00:00", "/", { channel: "Organic search", order: 30_000_000, distinct: "hj", person: PJ });
events.push(...organic, heard(J, "10:00:30", "ChatGPT", "chatgpt", { visit: organic[0]!, distinct: "hj", person: PJ }));
// K: ChatGPT fetched /pricing, hk visited it and said "chatgpt"
const fetched = visit(K, "10:05:00", "/pricing", { distinct: "hk", person: PK });
events.push(crawl(K, "10:00:00", "/pricing"), ...fetched, heard(K, "10:06:00", "chatgpt", "chatgpt", { visit: fetched[0]!, distinct: "hk", person: PK }));
// L: an anonymous visitor said "Perplexity" and ordered for 5; hs told the site's server "Claude" and paid 25 in Stripe
// after a direct visit; ht said "a friend", then "ChatGPT"; hf only "a friend"; he said "ChatGPT", ordered for 7, then
// was erased
const anon = visit(L, "09:00:00", "/", { channel: "Direct", order: 5_000_000 });
events.push(...anon, heard(L, "09:01:00", "Perplexity", "perplexity", { visit: anon[0]! }),
  ...visit(L, "10:00:00", "/", { channel: "Direct", distinct: "hs", person: PS }), heard(L, "11:00:00", "Claude", "claude", { distinct: "hs", person: PS, server: true }),
  heard(L, "12:00:00", "a friend", "", { distinct: "ht", person: PT }), heard(L, "12:30:00", "ChatGPT", "chatgpt", { distinct: "ht", person: PT }),
  heard(L, "13:00:00", "a friend", "", { distinct: "hf", person: PF }),
  heard(L, "14:00:00", "ChatGPT", "chatgpt", { distinct: "he", person: PE }), ...visit(L, "14:01:00", "/", { channel: "Direct", order: 7_000_000, distinct: "he", person: PE }));
// N: hb came from ChatGPT, said so and ordered for 49 (Stripe has the same 49), then paid 30 more in Stripe only
const buyer = visit(N, "10:00:00", "/", { order: 49_000_000, distinct: "hb", person: PB });
events.push(...buyer, heard(N, "10:00:30", "ChatGPT", "chatgpt", { visit: buyer[0]!, distinct: "hb", person: PB }));
// O: ho came from ChatGPT, paid 30 in Stripe only, then ordered for 49 (Stripe has the same 49)
// Q: hq came from ChatGPT and ordered for 40 (Stripe charged 49 for it), then paid 30 more in Stripe only
events.push(...visit(O, "10:00:00", "/", { order: 49_000_000, distinct: "ho" }), ...visit(Q, "10:00:00", "/", { order: 40_000_000, distinct: "hq" }));
// R: hr paid 49 in Stripe only after a Google visit, a day on ordered for 49 from ChatGPT (Stripe has the same 49)
events.push(...visit(R[0]!, "09:00:00", "/", { channel: "Organic search", distinct: "hr" }), ...visit(R[1]!, "10:00:00", "/", { order: 49_000_000, distinct: "hr" }));
// S: hs2 paid 30 in Stripe only after a Google visit, then ordered for 40 from ChatGPT (Stripe charged 49 for it)
events.push(...visit(S[0]!, "09:00:00", "/", { channel: "Organic search", distinct: "hs2" }), ...visit(S[1]!, "10:00:00", "/", { order: 40_000_000, distinct: "hs2" }));
// T: ht2 ordered for 25 with no currency (Stripe has the 25 in the project's currency)
events.push(...visit(T, "10:00:00", "/", { order: 25_000_000, currency: "", distinct: "ht2" }));
// U: hu came from ChatGPT, paid 33 in Stripe, then, a day on, ordered for 20 paid another way
events.push(...visit(U[0]!, "09:00:00", "/", { distinct: "hu" }), ...visit(U[1]!, "10:00:00", "/", { order: 20_000_000, distinct: "hu" }));
const revenue = [
  payment(H, "10:07:00", 49_000_000, { distinct: "p1" }),
  payment(H, "11:10:00", 100_000_000, { distinct: "p2", currency: CUR }),             // 0.5 EUR each: 50
  payment(H, "11:20:00", 999_000_000, { distinct: "p2", status: "failed" }),           // never money
  payment(H, "12:10:00", 70_000_000, { distinct: "p3" }),                             // a Direct visit's: not the chain's
  payment(H, "13:00:00", 20_000_000),                                                  // no distinct_id: left out
  payment(H, "14:00:00", 30_000_000, { source: "odoo", kind: "order" }),              // Odoo: left out
  payment(I, "10:30:00", 10_000_000, { distinct: "p4" }),
  payment(L, "10:10:00", 25_000_000, { distinct: "hs" }),
  payment(M, "11:00:00", 0, { currency: NO_RATE }),                                    // a zero amount is never missing a rate
  payment(N, "10:01:30", 49_000_000, { distinct: "hb" }), payment(N, "15:00:00", 30_000_000, { distinct: "hb" }),
  payment(O, "10:00:30", 30_000_000, { distinct: "ho" }), payment(O, "10:01:30", 49_000_000, { distinct: "ho" }),
  payment(Q, "10:01:30", 49_000_000, { distinct: "hq" }), payment(Q, "15:00:00", 30_000_000, { distinct: "hq" }),
  payment(R[0]!, "09:30:00", 49_000_000, { distinct: "hr" }), payment(R[1]!, "10:01:30", 49_000_000, { distinct: "hr" }),
  payment(S[0]!, "09:30:00", 30_000_000, { distinct: "hs2" }), payment(S[1]!, "10:01:30", 49_000_000, { distinct: "hs2" }),
  payment(T, "10:01:30", 25_000_000, { distinct: "ht2" }),
  payment(U[0]!, "12:00:00", 33_000_000, { distinct: "hu" }),
];

let ch: ClickHouseClient;
/** The same client, with each query's options seen first; `fail` refuses the queries it matches. */
const spy = (seen: { query: string; clickhouse_settings?: Record<string, unknown> }[], fail?: RegExp) => Object.assign(Object.create(ch), {
  query: (o: Parameters<ClickHouseClient["query"]>[0]) => (seen.push(o), fail?.test(o.query) ? Promise.reject(new Error("Timeout exceeded")) : ch.query(o)),
}) as ClickHouseClient;
const chain = (from: string, to = from) => aiChain(ch, ctx, { from, to }, defs);
const level = (c: AiChain, l: string) => c.levels.find(x => x.level === l)!;
/** Sessions per level, and the same with one visit at level `l` alone. */
const by = (c: AiChain) => Object.fromEntries(c.levels.map(x => [x.level, x.sessions]));
const one = (l: string) => ({ fetched_page: 0, fetched_site: 0, ai_referred: 0, [l]: 1 });

beforeAll(async () => {
  ch = createClient({ url: STACK.clickhouse });
  for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
    if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await ch.command({ query: st });
  await ch.insert({ table: "events", values: events, format: "JSONEachRow" });
  await ch.insert({ table: "src_revenue", values: revenue, format: "JSONEachRow" });
  await ch.insert({ table: "fx_daily", values: [{ currency: CUR, day: addDays(H, -3), rate_to_eur: 0.5, fetched_at: at(TODAY, "00:00:00").slice(0, 19) }], format: "JSONEachRow" });
});
afterAll(async () => {
  for (const t of ["events", "sessions", "src_revenue", "erasures"]) await ch.command({ query: `DELETE FROM ${t} WHERE project_id = {p:String}`, query_params: { p: project } });
  await ch.command({ query: `ALTER TABLE fx_daily DELETE WHERE currency = '${CUR}'`, clickhouse_settings: { mutations_sync: "1" } });
  await ch.close();
});

describe("ai_chain", () => {
  it("a fetch of the entry page five minutes before: fetched_page, with its conversion, its 49 and a 300 s lag", async () => {
    const c = await chain(A);
    expect(c.levels).toEqual([
      { level: "fetched_page", sessions: 1, conversions: 1, revenue: 49 },
      { level: "fetched_site", sessions: 0, conversions: 0, revenue: 0 },
      { level: "ai_referred", sessions: 0, conversions: 0, revenue: 0 },
    ]);
    expect(c.median_lag_seconds).toBe(300);
    expect(c.routes).toEqual([{ route: "/pricing", user_fetches: 1, matched_sessions: 1 }]);
    expect(c.currency).toBe("EUR");
    expect(c.note).toBe(NOTE);
  });

  it("a fetch of another page: fetched_site", async () => {
    expect(by(await chain(B))).toEqual(one("fetched_site"));
    expect((await chain(B)).median_lag_seconds).toBeNull();
  });

  it("a fetch outside the 30 minutes: ai_referred", async () => {
    expect(CHAIN_WINDOW_MS).toBe(30 * 60_000);
    expect(by(await chain(C))).toEqual(one("ai_referred"));
  });

  it("another assistant's fetch is no match", async () => {
    expect(by(await chain(D))).toEqual(one("ai_referred"));
  });

  it("an unverified fetch, or a training crawl, is no match", async () => {
    const c = await chain(E);
    expect(by(c)).toEqual(one("ai_referred"));
    expect(c.routes).toEqual([]); // neither is a user fetch that counts
  });

  it("a fetch before midnight reaches a visit after it, in a period that starts after midnight", async () => {
    const c = await chain(F1);
    expect(by(c)).toEqual(one("fetched_page"));
    expect(c.median_lag_seconds).toBe(1200);
  });

  it("the window holds exactly 30 minutes and an unknown fetch counts; a millisecond more is outside", async () => {
    const c = await chain(G);
    expect(level(c, "fetched_page").sessions).toBe(1);
    expect(level(c, "ai_referred").sessions).toBe(1);
  });

  it("money: an order sent both ways counts once, a Stripe-only person counts at their latest visit, the rest is left out", async () => {
    const c = await chain(H);
    expect(level(c, "fetched_page")).toEqual({ level: "fetched_page", sessions: 1, conversions: 1, revenue: 49 });
    // p2's 100 in the test currency at 0.5, given to the Perplexity visit (their latest before paying); the failed one never
    expect(level(c, "ai_referred")).toEqual({ level: "ai_referred", sessions: 1, conversions: 0, revenue: 50 });
    // the Stripe payment without distinct_id and the Odoo order
    expect(c.revenue_left_out).toBe(50);
  });

  it("an erased person's Stripe payment is no longer tied to their visit", async () => {
    expect(level(await chain(I), "ai_referred").revenue).toBe(10);
    const now = at(TODAY, "00:00:00");
    await ch.insert({ table: "erasures", values: [{ project_id: project, kind: "person", subject: P4, requested_at: now, done: 0, updated: now }], format: "JSONEachRow" });
    expect(level(await chain(I), "ai_referred")).toEqual({ level: "ai_referred", sessions: 1, conversions: 0, revenue: 0 });
  });

  it("the three levels add up to the AI assistants channel's visits for the period", async () => {
    const c = await chain(A, H);
    const visits = await runQuery(ch, { metrics: ["visits"], filters: [{ dimension: "channel", value: "AI assistants" }], period: { from: A, to: H }, compare: "none" }, ctx);
    const sum = c.levels.reduce((s, l) => s + l.sessions, 0);
    expect(sum).toBe(visits.totals.visits.value);
    expect(sum).toBe(10);
    expect(c.levels.map(l => [l.level, l.sessions])).toEqual([["fetched_page", 4], ["fetched_site", 1], ["ai_referred", 5]]);
    expect(c.median_lag_seconds).toBe(750); // 300, 300, 1200, 1800
  });

  const KEYS = ["overview", "pages", "referrers", "countries", "devices", "os", "events", "speed", "ai_traffic", "ai_chain", "conversions", "heard_from"];

  it("get_dashboard leaves the ai_chain block to detail, in its place after ai_traffic", async () => {
    const seen: { query: string }[] = [];
    const d = await getDashboard(spy(seen), ctx, { period: { from: H, to: H } }, defs);
    expect(Object.keys(d.blocks)).toEqual(KEYS);
    expect(d.blocks.ai_chain).toEqual(AI_CHAIN_ON_REQUEST);
    expect(d.notes).toContain("ai_chain isn't in this answer: get_dashboard with detail \"ai_chain\" gives it alone.");
    expect(seen.some(o => /ASOF LEFT JOIN fetches|WITH ai AS/.test(o.query))).toBe(false);
    await expect(getDashboard(ch, ctx, { period: { from: H, to: H } }, [])).rejects.toThrow(/conversion definitions/);
  });

  it("getDashboardDetail gives the chain alone", async () => {
    const seen: { query: string }[] = [];
    const d = await getDashboardDetail(spy(seen), ctx, "ai_chain", { period: { from: H, to: H } }, defs);
    expect(Object.keys(d.blocks)).toEqual(["ai_chain"]);
    expect(d.blocks.ai_chain).toEqual(await chain(H));
    expect(d.device).toBe("all");
    expect(d.detail).toBe("ai_chain");
    expect(seen.length).toBe(4);
  });

  it("getDashboardDetail: a failing chain query leaves a note and calls onError", async () => {
    const failed: string[] = [];
    const d = await getDashboardDetail(spy([], /ASOF LEFT JOIN fetches/), ctx, "ai_chain", { period: { from: H, to: H } }, defs, part => failed.push(part));
    expect(d.blocks.ai_chain).toEqual({ rows: [], note: expect.stringMatching(/AI chain couldn't be read/) });
    expect(failed).toEqual(["ai_chain"]);
  });

  it("getDashboardDetail refuses a period outside the kept days", async () => {
    await expect(getDashboardDetail(ch, ctx, "ai_chain", { period: { from: day(60), to: day(59) } }, defs)).rejects.toThrow(/keeps 30 days/);
  });

  it("getDashboardDetail refuses without the conversion definitions", async () => {
    await expect(getDashboardDetail(ch, ctx, "ai_chain", { period: { from: H, to: H } }, [])).rejects.toThrow(/conversion definitions/);
  });

  it("every chain query has its own time limit", async () => {
    const seen: { query: string; clickhouse_settings?: Record<string, unknown> }[] = [];
    await aiChain(spy(seen), ctx, { from: H, to: H }, defs);
    expect(seen.length).toBe(4);
    for (const o of seen) expect(o.clickhouse_settings?.max_execution_time).toBe(10);
  });

  it("an amount without an exchange rate is left out and said so, once per amount", async () => {
    const c = await chain(M);
    expect(level(c, "ai_referred")).toEqual({ level: "ai_referred", sessions: 1, conversions: 1, revenue: 0 });
    expect(c.money_note).toBe("1 amount had no exchange rate for its day and is left out of the money.");
    expect((await chain(H)).money_note).toBeUndefined();
  });

  it("self_reported: an organic visitor who said ChatGPT counts with their order, in no level", async () => {
    const c = await chain(J);
    expect(c.self_reported).toEqual({ people: 1, conversions: 1, revenue: 30, also_in_levels: 0 });
    expect(c.levels.every(l => l.sessions === 0 && l.revenue === 0)).toBe(true);
  });

  it("self_reported: a fetched_page visitor who also said ChatGPT is in also_in_levels; the levels don't change", async () => {
    const c = await chain(K);
    expect(c.self_reported).toEqual({ people: 1, conversions: 0, revenue: 0, also_in_levels: 1 });
    expect(c.levels).toEqual([
      { level: "fetched_page", sessions: 1, conversions: 0, revenue: 0 },
      { level: "fetched_site", sessions: 0, conversions: 0, revenue: 0 },
      { level: "ai_referred", sessions: 0, conversions: 0, revenue: 0 },
    ]);
  });

  it("self_reported: by person, else by visit; an answer to the server counts with Stripe; any answer naming an assistant; erased people never", async () => {
    // the anonymous visit (5), hs (25 in Stripe), ht, he (7); not hf
    expect((await chain(L)).self_reported).toEqual({ people: 4, conversions: 2, revenue: 37, also_in_levels: 0 });
    const now = at(TODAY, "00:00:00");
    await ch.insert({ table: "erasures", values: [{ project_id: project, kind: "person", subject: PE, requested_at: now, done: 0, updated: now }], format: "JSONEachRow" });
    expect((await chain(L)).self_reported).toEqual({ people: 3, conversions: 1, revenue: 30, also_in_levels: 0 });
  });

  it("a buyer's order takes the place of one Stripe payment, not all of them: 49 once, and the other 30", async () => {
    const c = await chain(N);
    expect(level(c, "ai_referred")).toEqual({ level: "ai_referred", sessions: 1, conversions: 1, revenue: 79 });
    expect(c.self_reported).toEqual({ people: 1, conversions: 1, revenue: 79, also_in_levels: 1 });
  });

  it("an order takes the place of the Stripe payment of its amount, else of the buyer's earliest one", async () => {
    // the 49 order is the later payment: the earlier 30 counts (by time alone, the 49 would count twice)
    expect(level(await chain(O), "ai_referred").revenue).toBe(79);
    // the 40 order matches no amount: it takes the place of the 49 at 10:01, the 30 counts
    expect(level(await chain(Q), "ai_referred").revenue).toBe(70);
  });

  it("an order and its Stripe copy count once even after an earlier Stripe-only payment of the same amount", async () => {
    // the Google visit has its 49; the ChatGPT visit has the order's 49, not the copy as well
    expect(level(await chain(R[0]!, R[1]!), "ai_referred").revenue).toBe(49);
  });

  it("an order and its Stripe copy count once even after an earlier Stripe-only payment of another amount", async () => {
    // the order says 40 and Stripe charged 49 a minute later: the 49 is the copy, the 30 is the Google visit's
    expect(level(await chain(S[0]!, S[1]!), "ai_referred").revenue).toBe(40);
  });

  it("an order with no currency takes the place of its Stripe copy in the project's currency", async () => {
    expect(level(await chain(T), "ai_referred").revenue).toBe(25);
  });

  it("an order with no Stripe payment near it takes nothing; an unrelated payment a day away still counts", async () => {
    expect(level(await chain(U[0]!, U[1]!), "ai_referred").revenue).toBe(53);
  });
});
