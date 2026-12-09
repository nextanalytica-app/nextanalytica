/**
 * The post-conversion survey's answers (spec 2026-11-30-conversion-survey): conversions and revenue by what people said
 * when asked "How did you hear about us?", beside the channel we attributed to the same visits. Raw rows in, `surveyAnswers`
 * and get_dashboard's `heard_from` block out.
 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { getDashboard, surveyAnswers, type ConversionDef, type ProjectContext } from "../src/index.ts";

const project = `it_survey_${process.env.IT_RUN ?? Date.now()}`.replace(/[^a-z0-9_]/gi, "_");
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
const TODAY = new Date().toISOString().slice(0, 10), D = addDays(TODAY, -3), E = addDays(TODAY, -4);
const defs: ConversionDef[] = [{ key: "purchase", rule: { order: true }, value: { from: "event" } }, { key: "lead", rule: { form: "contact", step: "submit" } }];
const ctx: ProjectContext = { projectId: project, today: TODAY, keepDays: 30, conversions: defs.map(d => d.key), currency: "EUR" };
const ERASED = randomUUID();

const at = (d: string, hms: string) => `${d} ${hms}.000`;
let sid = 0;
/** One visit from `channel`: a page view, then its order, its form sent and its answers (each `[props, hms]`), in order. */
const visit = (d: string, channel: string, o: { order?: number; lead?: boolean; answers?: Record<string, string>[]; distinct?: string; person?: string } = {}) => {
  const session = ++sid;
  const common = { project_id: project, day: d, session_id: session, visitor_id: 1_000 + session, consented: o.distinct ? 1 : 0, distinct_id: o.distinct ?? "", ...(o.person ? { person_id: o.person } : {}),
    hostname: "example.com", channel, device: "desktop", country: "DE", path: "/thanks", route: "/thanks", retention_days: 36500, sample_rate: 1 };
  return [
    { ...common, event_id: randomUUID(), ts: at(d, "10:00:00"), type: "pageview" },
    ...(o.order ? [{ ...common, event_id: randomUUID(), ts: at(d, "10:01:00"), type: "order", value_micros: o.order, currency: "EUR", order_ref: `o${session}` }] : []),
    ...(o.lead ? [{ ...common, event_id: randomUUID(), ts: at(d, "10:01:00"), type: "form", name: "submit", form_id: "contact" }] : []),
    ...(o.answers ?? []).map((props, i) => ({ ...common, event_id: randomUUID(), ts: at(d, `10:02:0${i}`), type: "custom", name: "heard_from", props })),
  ];
};
const survey = (choice: string, answer: string, conversion = "purchase", ai = "") => ({ answer, choice, conversion, lang: "en", heard_ai: ai });

const events = [
  ...visit(D, "Organic search", { order: 49_000_000, answers: [survey("google", "Google search")] }),
  ...visit(D, "Direct", { order: 30_000_000, answers: [survey("ai", "AI assistant", "purchase", "ai")] }),
  ...visit(D, "Direct", { order: 20_000_000 }), // a conversion nobody answered for
  ...visit(D, "Paid social", { lead: true, answers: [survey("other", "A Podcast ", "lead")] }),
  // asked twice in one visit (a new tab before a yes): the last answer counts, once
  ...visit(D, "Direct", { order: 10_000_000, answers: [survey("friend", "A friend or colleague"), survey("meta", "Instagram or Facebook")] }),
  // answers from the site's own form (no choice): an assistant named is "ai", anything else "other"
  ...visit(D, "Organic search", { answers: [{ answer: "Perplexity", heard_ai: "perplexity" }] }),
  ...visit(D, "Organic search", { answers: [{ answer: "my neighbour", heard_ai: "" }] }),
  // an erased person's answer never shows
  ...visit(D, "Direct", { order: 99_000_000, answers: [survey("google", "Google search")], distinct: "gone", person: ERASED }),
];

let ch: ClickHouseClient;
beforeAll(async () => {
  ch = createClient({ url: STACK.clickhouse });
  for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
    if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await ch.command({ query: st });
  await ch.insert({ table: "events", values: events, format: "JSONEachRow" });
  const now = at(TODAY, "00:00:00");
  await ch.insert({ table: "erasures", values: [{ project_id: project, kind: "person", subject: ERASED, requested_at: now, done: 0, updated: now }], format: "JSONEachRow" });
});
afterAll(async () => {
  for (const t of ["events", "sessions", "erasures"]) await ch.command({ query: `DELETE FROM ${t} WHERE project_id = {p:String}`, query_params: { p: project } });
  await ch.close();
});

describe("surveyAnswers", () => {
  it("conversions and revenue by answer, the most converting first, each with the channels we attributed to the same visits", async () => {
    const s = await surveyAnswers(ch, ctx, { from: D, to: D }, defs);
    expect(s.rows).toEqual([
      { answer: "google", label: "Google search", people: 1, conversions: 1, revenue: 49, channels: [{ channel: "Organic search", conversions: 1, visits: 1 }] },
      { answer: "ai", label: "ChatGPT or another AI assistant", people: 2, conversions: 1, revenue: 30, channels: [{ channel: "Direct", conversions: 1, visits: 1 }, { channel: "Organic search", conversions: 0, visits: 1 }] },
      { answer: "meta", label: "Instagram or Facebook", people: 1, conversions: 1, revenue: 10, channels: [{ channel: "Direct", conversions: 1, visits: 1 }] },
      { answer: "other", label: "Other", people: 2, conversions: 1, revenue: 0, channels: [{ channel: "Paid social", conversions: 1, visits: 1 }, { channel: "Organic search", conversions: 0, visits: 1 }] },
    ]);
    expect(s.other_answers).toEqual([{ text: "a podcast", count: 1 }, { text: "my neighbour", count: 1 }]);
    expect(s).toMatchObject({ conversions: 5, answered_conversions: 4, currency: "EUR" });
    expect(s.note).toMatch(/not of traffic/);
  });

  it("a period without answers has no rows", async () => {
    const s = await surveyAnswers(ch, ctx, { from: E, to: E }, defs);
    expect(s.rows).toEqual([]);
  });

  it("is get_dashboard's heard_from block, or its note when nobody answered", async () => {
    const d = await getDashboard(ch, ctx, { period: { from: D, to: D } }, defs);
    expect((d.blocks.heard_from as { rows: { answer: string }[] }).rows.map(r => r.answer)).toEqual(["google", "ai", "meta", "other"]);
    const empty = await getDashboard(ch, ctx, { period: { from: E, to: E } }, defs);
    expect(empty.blocks.heard_from).toEqual({ rows: [], note: "No answers to \"How did you hear about us?\" in this period. Answers a site sends itself as heard_from count here." });
    const said = await getDashboard(ch, ctx, { period: { from: E, to: E } }, defs, undefined, { noAnswers: "Said." });
    expect(said.blocks.heard_from).toEqual({ rows: [], note: "Said." });
    // small enough to sit beside the rest: well under 6,000 tokens (about 4 characters each)
    expect(JSON.stringify(d.blocks.heard_from).length).toBeLessThan(6_000);
  });
});
