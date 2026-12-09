/**
 * Google Analytics 4 (BACKLOG E8.5): sessions and key events by day, source / medium and campaign, for the property
 * chosen as choice.ts says (the one whose web stream is the project's domain, or the person's pick), the last 30 days pulled again on each sync. Days are the property's own.
 */
import type { Adapter, PullContext } from "./sync.ts";
import { scrubText } from "@nextanalytica/platform/logger";
import { matchHost, ranked, type Candidate } from "./choice.ts";

const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; } };

/** Which quota a 429 means: the body's `propertyQuota` or `error.details` when they say, else its message ("... per day ..."), else the hour. */
function quotaOf(text: string): { quota: "hour" | "day"; why: string } {
  let j: { error?: { message?: string; details?: unknown }; propertyQuota?: Record<string, { remaining?: number } | undefined> } = {};
  try { j = JSON.parse(text); } catch { /* not JSON: the raw text decides */ }
  const left = (k: string) => j.propertyQuota?.[k]?.remaining;
  if (left("tokensPerDay") === 0) return { quota: "day", why: "propertyQuota" };
  if (left("tokensPerHour") === 0 || left("tokensPerProjectPerHour") === 0) return { quota: "hour", why: "propertyQuota" };
  const details = j.error?.details ? JSON.stringify(j.error.details) : "";
  if (/per.?day|daily/i.test(details)) return { quota: "day", why: "error.details" };
  if (/per.?hour|hourly/i.test(details)) return { quota: "hour", why: "error.details" };
  return { quota: /per day|daily/i.test(j.error?.message ?? text) ? "day" : "hour", why: "message" };
}

/** A Google Analytics call with this sync's access token; a refused one means connect again. */
const caller = (o: PullContext) => async (url: string, init?: RequestInit) => {
  const token = await o.googleAccess();
  const r = await o.http(url, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, signal: AbortSignal.timeout(30_000) });
  if (r.status === 401 || r.status === 403) throw Object.assign(new Error("Google Analytics refused our access: connect it again"), { auth: true });
  if (r.status === 429) {
    const text = await r.text().catch(() => ""), { quota, why } = quotaOf(text);
    throw Object.assign(new Error(`Google Analytics quota is used up for now (${why}): ${scrubText(text).replace(/\s+/g, " ").trim().slice(0, 200)}`), { quota });
  }
  if (!r.ok) {
    // Google says why in `error.message` (a bad metric name, say); a body that is not JSON adds nothing
    let why = "";
    try { why = String(((await r.json()) as { error?: { message?: unknown } }).error?.message ?? ""); } catch { /* no JSON body */ }
    why = scrubText(why).replace(/\s+/g, " ").trim().slice(0, 200);
    throw new Error(`Google Analytics answered ${r.status}${why ? `: ${why}` : ""}`);
  }
  return r.json() as Promise<Record<string, unknown>>;
};

export const ga4: Adapter = {
  table: "src_analytics_daily",
  tables: ["src_analytics_daily", "src_analytics_pages_daily", "src_analytics_geo_daily"],
  async candidates(o: PullContext) {
    const call = caller(o), admin = o.base ?? "https://analyticsadmin.googleapis.com";
    const summaries = ((await call(`${admin}/v1beta/accountSummaries?pageSize=200`)).accountSummaries ?? []) as { displayName?: string; propertySummaries?: { property: string; displayName: string }[] }[];
    const out: Candidate[] = [];
    for (const a of summaries) for (const p of a.propertySummaries ?? []) {
      const streams = ((await call(`${admin}/v1beta/${p.property}/dataStreams`)).dataStreams ?? []) as { webStreamData?: { defaultUri?: string } }[];
      const uris = streams.map(x => x.webStreamData?.defaultUri ?? "").filter(Boolean);
      // the best of its web streams decides; a property with no web stream is still offered, last
      const rated = uris.map(u => ({ u, m: matchHost(host(u), o.domains) }));
      const best = rated.find(x => x.m === "exact") ?? rated.find(x => x.m === "sub") ?? rated[0];
      out.push({ id: p.property, name: a.displayName && a.displayName !== p.displayName ? `${p.displayName} (${a.displayName})` : p.displayName, uri: best?.u ?? "", match: best?.m ?? "other" });
    }
    return ranked(out);
  },
  async pull(o: PullContext) {
    o.setAccount(o.targetName ?? o.target!);
    return (await report(o, new Date(o.since * 1000).toISOString().slice(0, 10), "today", ["daily"])).tables[0]!.rows;
  },
  /**
   * The daily report first, handed on as it lands; a failure of the pages or geo report or of its writing (too many
   * rows, Google's error; not a quota or sign-in one) is marked `extra`, so the daily rows already written stay.
   */
  async pullAll(o: PullContext, each: (t: { table: string; rows: Record<string, unknown>[] }) => Promise<void>) {
    o.setAccount(o.targetName ?? o.target!);
    const from = new Date(o.since * 1000).toISOString().slice(0, 10);
    for (const k of ["daily", "pages", "geo"] as const) {
      try { await each((await report(o, from, "today", [k])).tables[0]!); }
      catch (e) { throw k === "daily" || (e as { quota?: string; auth?: boolean }).quota || (e as { auth?: boolean }).auth ? e : Object.assign(e as Error, { extra: true }); }
    }
  },
};

type Tables = { table: string; rows: Record<string, unknown>[] }[];
/** What the property has left: its own hour and day, and (`projectHourLeft`, when Google says) our app's share of its hour. */
type Quota = { hourLeft: number; hourTotal: number; dayLeft: number; dayTotal: number; projectHourLeft?: number };
type GaRow = { dimensionValues: { value: string }[]; metricValues: { value: string }[] };
const iso = (d: string) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
const num = (r: GaRow, i: number) => Math.round(Number(r.metricValues[i]?.value ?? 0));
const REPORTS = {
  daily: { table: "src_analytics_daily", dimensions: ["sessionSourceMedium", "sessionCampaignName"], metrics: ["sessions", "keyEvents"],
    row: (r: GaRow, d: string[]) => ({ day: iso(d[0]!), source_medium: d[1] ?? "", campaign: d[2] === "(not set)" ? "" : d[2] ?? "", sessions: num(r, 0), key_events: num(r, 1) }) },
  // entries come from a second report (`landingPage` with `sessions`): GA4 has no `entrances` metric
  pages: { table: "src_analytics_pages_daily", dimensions: ["pagePath"], metrics: ["screenPageViews"],
    row: (r: GaRow, d: string[]) => ({ day: iso(d[0]!), page_path: d[1] ?? "", pageviews: num(r, 0), entries: 0 }) },
  geo: { table: "src_analytics_geo_daily", dimensions: ["countryId", "deviceCategory"], metrics: ["sessions", "keyEvents"],
    row: (r: GaRow, d: string[]) => ({ day: iso(d[0]!), country: d[1] ?? "", device: (d[2] ?? "").toLowerCase(), sessions: num(r, 0), key_events: num(r, 1) }) },
};
/** A `landingPage` value as a page path: GA4 adds the query string (cut here, as `pagePath` has none); "(not set)" and empty ones belong to no page. */
const landingPath = (v: string | undefined) => { const p = (v ?? "").replace(/[?#].*$/, ""); return p === "" || p === "(not set)" ? undefined : p; };
const PAGE = 100_000, MAX_PAGES = 50;
/** Too many rows for one read (`size`, as sync.ts's limits mark theirs): a shorter range may fit. */
const tooBig = (message: string) => Object.assign(new Error(message), { size: true });

async function report(o: PullContext, from: string, to: string, only: (keyof typeof REPORTS)[] = ["daily", "pages", "geo"]) {
  const call = caller(o), data = o.base ?? "https://analyticsdata.googleapis.com", max = o.maxRows ?? MAX_PAGES * PAGE;
  const tables: Tables = [];
  let quota: Quota | undefined;
  for (const k of only) {
    const spec = REPORTS[k], rows: Record<string, unknown>[] = [];
    // one report, paged: each row to `add`, which says how many rows it keeps (the cap is on that count)
    const read = async (dimensions: string[], metrics: string[], add: (r: GaRow, d: string[]) => void, kept: () => number) => {
      let offset = 0, done = false;
      for (let page = 0; page < MAX_PAGES && !done; page++) {
        const j = await call(`${data}/v1beta/${o.target}:runReport`, { method: "POST", body: JSON.stringify({
          dateRanges: [{ startDate: from, endDate: to }], dimensions: [{ name: "date" }, ...dimensions.map(name => ({ name }))],
          metrics: metrics.map(name => ({ name })), orderBys: ["date", ...dimensions].map(dimensionName => ({ dimension: { dimensionName } })), limit: PAGE, offset, returnPropertyQuota: true }) });
        const got = (j.rows ?? []) as GaRow[];
        for (const r of got) add(r, r.dimensionValues.map(v => v.value));
        const q = j.propertyQuota as Record<"tokensPerHour" | "tokensPerDay" | "tokensPerProjectPerHour", { consumed?: number; remaining?: number } | undefined> | undefined;
        if (q?.tokensPerHour && q.tokensPerDay) quota = {
          hourLeft: q.tokensPerHour.remaining ?? 0, hourTotal: (q.tokensPerHour.remaining ?? 0) + (q.tokensPerHour.consumed ?? 0),
          dayLeft: q.tokensPerDay.remaining ?? 0, dayTotal: (q.tokensPerDay.remaining ?? 0) + (q.tokensPerDay.consumed ?? 0),
          ...(q.tokensPerProjectPerHour ? { projectHourLeft: q.tokensPerProjectPerHour.remaining ?? 0 } : {}) };
        offset += got.length;
        done = !got.length || offset >= Number(j.rowCount ?? 0);
        if (kept() > max) throw tooBig(`Google Analytics has more than ${max.toLocaleString("en-US")} rows in one ${k} report: ask for a shorter range`);
      }
      if (!done) throw tooBig(`Google Analytics has more than ${(MAX_PAGES * PAGE).toLocaleString("en-US")} rows in one ${k} report: ask for a shorter range`);
    };
    if (k === "pages") {
      // pageviews by (day, path), then entries by (day, landing path) merged in; a landing path the first report never saw still gets its row
      const byKey = new Map<string, Record<string, unknown>>();
      await read(REPORTS.pages.dimensions, REPORTS.pages.metrics, (r, d) => { const row = REPORTS.pages.row(r, d); byKey.set(`${row.day}\n${row.page_path}`, row); }, () => byKey.size);
      await read(["landingPage"], ["sessions"], (r, d) => {
        const path = landingPath(d[1]);
        if (path === undefined) return;
        const day = iso(d[0]!), key = `${day}\n${path}`, row = byKey.get(key) ?? { day, page_path: path, pageviews: 0, entries: 0 };
        row.entries = Number(row.entries) + num(r, 0);
        byKey.set(key, row);
      }, () => byKey.size);
      rows.push(...byKey.values());
    } else await read(spec.dimensions, spec.metrics, (r, d) => rows.push(spec.row(r, d)), () => rows.length);
    tables.push({ table: spec.table, rows });
  }
  return { tables, ...(quota ? { quota } : {}) };
}

/** GA4 for any range (YYYY-MM-DD, property days): today's three tables, and the quota the property had left. */
export async function ga4Range(o: PullContext, from: string, to: string): Promise<{ tables: Tables; quota?: Quota }> {
  return report(o, from, to);
}

/** The first day worth asking for: the property's own start (Admin API `createTime`), never before GA4's own 2020-08-01. */
export async function ga4Start(o: PullContext): Promise<string> {
  const floor = "2020-08-01", admin = o.base ?? "https://analyticsadmin.googleapis.com";
  const made = String((await caller(o)(`${admin}/v1beta/${o.target}`)).createTime ?? "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(made) && made > floor ? made : floor;
}
