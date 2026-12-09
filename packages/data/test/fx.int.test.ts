/**
 * Exchange rates (E8.2): the ECB's file into `fx_daily`, and a day's rate as of that day. The fixture uses XTS, the
 * ISO code kept for tests, so the shared local database never gets made-up rates for a real currency.
 */
import { readFileSync } from "node:fs";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { parseEcb, rateToEur, refreshFx, ECB_90_DAYS, ECB_DAILY } from "../src/fx.ts";

const day = (d: string, rate: string) => `<Cube time="${d}"><Cube currency="XTS" rate="${rate}"/></Cube>`;
const file = (...days: string[]) => `<?xml version="1.0" encoding="UTF-8"?><gesmes:Envelope><Cube>${days.join("")}</Cube></gesmes:Envelope>`;
let ch: ClickHouseClient;

beforeAll(async () => {
  ch = createClient({ url: STACK.clickhouse });
  for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
    if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await ch.command({ query: st });
  await ch.command({ query: "ALTER TABLE fx_daily DELETE WHERE currency = 'XTS'", clickhouse_settings: { mutations_sync: "1" } });
});
afterAll(async () => {
  await ch.command({ query: "ALTER TABLE fx_daily DELETE WHERE currency = 'XTS'", clickhouse_settings: { mutations_sync: "1" } });
  await ch.close();
});

describe("exchange rates", () => {
  it("parses the ECB's file: EUR per unit, EUR itself 1, nonsense left out", () => {
    expect(parseEcb(file(day("2026-11-13", "2"), `<Cube time="2026-11-14"><Cube currency="XTS" rate="0"/><Cube currency="bad" rate="1"/></Cube>`))).toEqual([
      { currency: "EUR", day: "2026-11-13", rate_to_eur: 1 }, { currency: "XTS", day: "2026-11-13", rate_to_eur: 0.5 },
      { currency: "EUR", day: "2026-11-14", rate_to_eur: 1 },
    ]);
  });

  it("keeps the rates; a weekend day takes Friday's; a newer fetch of a day replaces it", async () => {
    const asked: string[] = [];
    const ecb = (xml: string) => (async (url: string) => { asked.push(url); return new Response(xml); }) as unknown as typeof fetch;
    const now = new Date("2026-11-17T16:30:00Z");
    // the first run (or one after a gap) asks for 90 days; this one is behind if nothing recent is stored
    await refreshFx(ch, { fetch: ecb(file(day("2026-11-13", "2"), day("2026-11-16", "4"))), now });
    expect(await rateToEur(ch, "XTS", "2026-11-15")).toBe(0.5);   // Sunday: Friday's
    expect(await rateToEur(ch, "xts", "2026-11-16")).toBe(0.25);
    expect(await rateToEur(ch, "XTS", "2026-11-12")).toBeNull();  // before any rate
    await refreshFx(ch, { fetch: ecb(file(day("2026-11-16", "5"))), now: new Date("2026-11-17T17:00:00Z") });
    expect(await rateToEur(ch, "XTS", "2026-11-16")).toBe(0.2);
    expect(asked.every(u => u === ECB_90_DAYS || u === ECB_DAILY)).toBe(true);
    await expect(refreshFx(ch, { fetch: (async () => new Response("down", { status: 503 })) as unknown as typeof fetch, now })).rejects.toThrow(/503/);
  });
});
