/**
 * Exchange rates (BACKLOG E8.2, §7.12): the European Central Bank's reference rates, published on working days around
 * 16:00 CET, kept in `fx_daily` as EUR per one unit of each currency. A day without rates (weekends, TARGET holidays)
 * has no row; reads take the latest rate on or before the day (an ASOF join), and two currencies are never added raw.
 */
import type { ClickHouseClient } from "@clickhouse/client";

export const ECB_DAILY = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
export const ECB_90_DAYS = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml";

export interface FxRow { currency: string; day: string; rate_to_eur: number }

/**
 * The ECB's XML: `<Cube time="YYYY-MM-DD">` days, each with `<Cube currency="USD" rate="1.0812"/>` (units per euro).
 * EUR itself is 1 on each day. Anything that doesn't parse is left out, not guessed.
 */
export function parseEcb(xml: string): FxRow[] {
  const out: FxRow[] = [];
  for (const day of xml.matchAll(/<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]\s*>([\s\S]*?)<\/Cube>/g)) {
    const d = day[1]!;
    out.push({ currency: "EUR", day: d, rate_to_eur: 1 });
    for (const c of day[2]!.matchAll(/<Cube\s+currency=['"]([A-Z]{3})['"]\s+rate=['"]([0-9.]+)['"]\s*\/>/g)) {
      const perEuro = Number(c[2]);
      if (perEuro > 0 && Number.isFinite(perEuro)) out.push({ currency: c[1]!, day: d, rate_to_eur: 1 / perEuro });
    }
  }
  return out;
}

/**
 * The FX job: the last 90 days the first time (or after a gap of more than a few days), the day's file otherwise.
 * Rows are replaced by newer fetches (`ReplacingMergeTree(fetched_at)`), so running it again is harmless.
 */
export async function refreshFx(ch: ClickHouseClient, o: { fetch?: typeof fetch; now?: Date } = {}) {
  const f = o.fetch ?? fetch, now = o.now ?? new Date();
  const [last] = await (await ch.query({ query: "SELECT toString(max(day)) AS d, count() AS n FROM fx_daily", format: "JSONEachRow" })).json<{ d: string; n: string }>();
  const behind = !last || Number(last.n) === 0 || (now.getTime() - Date.parse(last.d)) / 86_400_000 > 4;
  const res = await f(behind ? ECB_90_DAYS : ECB_DAILY, { headers: { accept: "application/xml" }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`The ECB answered ${res.status}`);
  const rows = parseEcb(await res.text());
  if (!rows.length) throw new Error("The ECB's file had no rates");
  const fetched = now.toISOString().slice(0, 19).replace("T", " ");
  await ch.insert({ table: "fx_daily", format: "JSONEachRow", values: rows.map(r => ({ ...r, fetched_at: fetched })) });
  return { days: new Set(rows.map(r => r.day)).size, rates: rows.length };
}

/** EUR per one unit of a currency on a day: the latest rate on or before it; null when none is known. */
export async function rateToEur(ch: ClickHouseClient, currency: string, day: string): Promise<number | null> {
  const [r] = await (await ch.query({
    query: "SELECT argMax(rate_to_eur, day) AS r FROM (SELECT day, argMax(rate_to_eur, fetched_at) AS rate_to_eur FROM fx_daily WHERE currency = {c:String} AND day <= {d:Date} GROUP BY day) HAVING count() > 0",
    query_params: { c: currency.toUpperCase(), d: day }, format: "JSONEachRow" })).json<{ r: number }>();
  return r ? Number(r.r) : null;
}
