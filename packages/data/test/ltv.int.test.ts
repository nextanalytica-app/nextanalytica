/**
 * LTV and repeat purchase (plan 2026-11-30-shopify-pixel-3, Task 4): customers by the channel of their first order,
 * what they spent by 30, 60, 90, 180 and 365 days after it, and how many bought again; a horizon not reached yet is null.
 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { getPerson, runLtv, type ProjectContext } from "../src/index.ts";

const project = `it_ltv_${process.env.IT_RUN ?? Date.now()}`.replace(/[^a-z0-9_]/gi, "_");
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
const TODAY = new Date().toISOString().slice(0, 10), day = (k: number) => addDays(TODAY, -k);
const ctx: ProjectContext = { projectId: project, today: TODAY, keepDays: 400, conversions: [], currency: "EUR" };
const visit = (d: string, distinct: string, channel: string) => ({ project_id: project, event_id: randomUUID(), day: d, ts: `${d} 09:00:00.000`, type: "pageview", session_id: Math.floor(Math.random() * 1e9),
  visitor_id: 1, consented: 1, distinct_id: distinct, hostname: "shop.io", channel, ai_source: "", path: "/", route: "/", retention_days: 36500, sample_rate: 1 });
const order = (d: string, amount: number, o: { distinct?: string; customer?: string; email?: string }) => ({
  project_id: project, source: "shopify", ref_id: `order:s:${randomUUID()}`, at: `${d} 12:00:00.000`, day: d, kind: "order", status: "paid", amount_micros: amount, currency: "EUR", product: "#1",
  session_id: 0, distinct_id: o.distinct ?? "", landing_route: "", utm_source: "", utm_campaign: "", channel: "", customer_ref: o.customer ?? "", email_hash: o.email ?? "", synced_at: `${d} 13:00:00`, retention_days: 36500 });
const PA = randomUUID(), PB = randomUUID();

let ch: ClickHouseClient;
beforeAll(async () => {
  ch = createClient({ url: STACK.clickhouse });
  for (const stmt of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n").map(s => s.trim()).filter(Boolean)) await ch.command({ query: stmt });
  await ch.insert({ table: "events", format: "JSONEachRow", values: [visit(day(200), "dev-a", "Paid social"), visit(day(40), "dev-b", "Organic search")] });
  await ch.insert({ table: "person_distinct_id", format: "JSONEachRow", values: [{ project_id: project, distinct_id: "dev-a", person_id: PA, version: 1, is_deleted: 0 }, { project_id: project, distinct_id: "dev-b", person_id: PB, version: 1, is_deleted: 0 },
    { project_id: project, distinct_id: "shopify:s:A", person_id: PA, version: 1, is_deleted: 0 }] });
  await ch.insert({ table: "src_revenue", format: "JSONEachRow", values: [
    order(day(200), 100_000_000, { distinct: "dev-a", customer: "shopify:s:A" }), order(day(150), 50_000_000, { customer: "shopify:s:A" }),
    order(day(40), 80_000_000, { distinct: "dev-b", customer: "shopify:s:B" }),
    // another customer's order on A's device: never A's
    order(day(260), 9_000_000, { distinct: "dev-a", customer: "shopify:s:Z" }),
    order(day(100), 20_000_000, { email: "h-c" }), order(day(60), 20_000_000, { email: "h-c" }),
  ] });
});
afterAll(async () => {
  for (const t of ["events", "sessions", "person_distinct_id", "src_revenue"]) await ch.command({ query: `DELETE FROM ${t} WHERE project_id = {p:String}`, query_params: { p: project } });
  await ch.close();
});

describe("LTV", () => {
  it("by the channel of the first order: customers, repeat rate, revenue per customer by horizon (null until reached)", async () => {
    const a = await runLtv(ch, { kind: "ltv", period: { from: day(250), to: day(0) }, by: "channel" }, ctx);
    const got = Object.fromEntries(a.rows.map(r => [r.dims.channel, r.values]));
    expect(got["Paid social"]).toMatchObject({ customers: 1, repeat_rate: 1, ltv_30: 100, ltv_90: 150, ltv_365: null });
    expect(got["Organic search"]).toMatchObject({ customers: 1, repeat_rate: 0, ltv_30: 80, ltv_90: null });
    expect(got.Unattributed).toMatchObject({ customers: 1, repeat_rate: 1, ltv_30: 20, ltv_90: 40 });
    expect(a.notes.join(" ")).toMatch(/last click/);
  });
  it("a period with no first orders: no rows", async () => {
    expect((await runLtv(ch, { kind: "ltv", period: { from: day(30), to: day(0) } }, ctx)).rows).toEqual([]);
  });
  it("get_person shows the person's paid orders and their total", async () => {
    const p = await getPerson(ch, ctx, "shopify:s:A");
    expect(p.orders.map(o => o.amount)).toEqual([50, 100]);
    expect(p.orders_total).toEqual({ EUR: 150 });
  });
});
