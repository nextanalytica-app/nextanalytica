/**
 * A sample project's week, as `query` would answer it: the weekly email's tests and its preview without a database
 * (`pnpm --filter @nextanalytica/worker weekly:preview --sample`). Made-up numbers for a made-up shop.
 */
import type { Answer, SpecInput } from "@nextanalytica/data";

type Pair = [number, number | null];
const v = ([value, previous]: Pair) => ({ value, previous, change: previous ? (value - previous) / previous : null });
const vals = (o: Record<string, Pair>) => Object.fromEntries(Object.entries(o).map(([k, p]) => [k, v(p)]));
const answer = (period: Answer["period"], rows: [Record<string, string>, Record<string, Pair>][], totals: Record<string, Pair>): Answer =>
  ({ period, rows: rows.map(([dims, values]) => ({ dims, values: vals(values) })), totals: vals(totals), more: false, notes: [] });
/** An answer without a comparison (ROAS by campaign, spend against conversions). */
const flat = (period: Answer["period"], rows: [Record<string, string>, Record<string, number | null>][], totals: Record<string, number | null>): Answer =>
  ({ period, rows: rows.map(([dims, values]) => ({ dims, values: Object.fromEntries(Object.entries(values).map(([k, x]) => [k, { value: x }])) })),
    totals: Object.fromEntries(Object.entries(totals).map(([k, x]) => [k, { value: x }])), more: false, notes: [] });

export const SAMPLE = { id: "0192f1a2-7c3e-7000-8000-00000000a001", label: "northwind.example", currency: "EUR", tz: "Europe/Berlin",
  conversions: [{ key: "purchase", label: "Purchase" }] };

/** The sample's answers to "How did you hear about us?", as surveyAnswers gives them (only what the email reads). */
export const sampleHeard = async () => ({ rows: [{ answer: "google", people: 6 }, { answer: "ai", people: 4 }, { answer: "friend", people: 2 }, { answer: "other", people: 1 }] });

export async function sampleAsk(s: SpecInput): Promise<Answer> {
  const p = s.period as Answer["period"], m = s.metrics.join(","), d = (s.dimensions ?? []).join(",");
  if (m === "visitors,visits") return answer(p, [], { visitors: [1240, 1107], visits: [1580, 1295] });
  if (m === "acq_visits" && d === "channel") return answer(p, [
    [{ channel: "Organic search" }, { acq_visits: [620, 440] }], [{ channel: "Direct" }, { acq_visits: [410, 425] }], [{ channel: "AI assistants" }, { acq_visits: [90, 60] }],
    [{ channel: "Paid search" }, { acq_visits: [60, 200] }], [{ channel: "Email" }, { acq_visits: [45, 0] }], [{ channel: "Referral" }, { acq_visits: [30, 25] }],
  ], { acq_visits: [1255, 1150] });
  if (m === "crawl_hits") return answer(p, [], { crawl_hits: [1204, 980] });
  if (m === "conversions[purchase]") return answer(p, [
    [{ channel: "Organic search" }, { "conversions[purchase]": [10, 5] }], [{ channel: "Paid search" }, { "conversions[purchase]": [8, 4] }], [{ channel: "Direct" }, { "conversions[purchase]": [6, 3] }],
  ], { "conversions[purchase]": [24, 12] });
  if (m === "conversions[signup]") return answer(p, [[{ channel: "Direct" }, { "conversions[signup]": [3, 2] }]], { "conversions[signup]": [3, 2] });
  if (m === "revenue") return answer(p, [
    [{ channel: "Organic search" }, { revenue: [1500, 1300] }], [{ channel: "Paid search" }, { revenue: [1200, 900] }], [{ channel: "Direct" }, { revenue: [720, 770] }],
  ], { revenue: [3420, 2970] });
  if (s.attribution) return flat(p, [
    [{ ad_campaign: "Spring sale" }, { spend: 300, roas: 4.1, orders: 12 }], [{ ad_campaign: "Brand search" }, { spend: 250, roas: 0.6, orders: 5 }],
    [{ ad_campaign: "Retargeting" }, { spend: 150, roas: 3, orders: 1 }], [{ ad_campaign: "Prospecting" }, { spend: 100, roas: 1.2, orders: 4 }],
  ], { spend: 800, roas: 2.4, orders: 22 });
  if (m.startsWith("spend,cost_per_conversion")) return flat(p, [], { spend: 800, [s.metrics[1]!]: 33.33 });
  if (m === "spend") return flat(p, [], { spend: 800 });
  throw new Error(`the sample has no answer for ${m} by ${d || "nothing"}`);
}
