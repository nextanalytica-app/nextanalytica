/**
 * Google Search Console (BACKLOG E8.4, §7.9 `src_gsc_daily`): clicks, impressions and position by day, page, query,
 * device and country for the project's site, the last 30 days pulled again on each sync (Google fills in the newest
 * days late). The site is chosen as choice.ts says: the one site that is the project's domain (a domain property covers
 * its https and http prefixes, with and without www), or the person's pick. Days are Google's own (Pacific time), as the builder's note says.
 */
import type { Adapter, PullContext } from "./sync.ts";
import { matchHost, ranked, type Candidate } from "./choice.ts";

/** A Search Console call with this sync's access token; a refused one means connect again. */
async function googleGet(o: PullContext, path: string, init?: RequestInit) {
  const base = o.base ?? "https://www.googleapis.com", token = await o.googleAccess();
  const r = await o.http(`${base}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, signal: AbortSignal.timeout(30_000) });
  if (r.status === 401 || r.status === 403) throw Object.assign(new Error("Search Console refused our access: connect it again"), { auth: true });
  if (r.status === 429) throw Object.assign(new Error("Search Console quota is used up for now"), { quota: "hour" });
  if (!r.ok) throw new Error(`Search Console answered ${r.status}`);
  return r.json() as Promise<Record<string, unknown>>;
}

const ROWS = 25_000, MAX_PAGES = 20;

/** The Search Console property for a domain, from the sites this sign-in can read (kept for older callers and tests). */
export function pickSite(domain: string, sites: { siteUrl: string; permissionLevel?: string }[]): string | null {
  const d = domain.replace(/^www\./, "").toLowerCase();
  const ok = sites.filter(s => s.permissionLevel !== "siteUnverifiedUser").map(s => s.siteUrl);
  for (const want of [`sc-domain:${d}`, `https://${d}/`, `https://www.${d}/`, `http://${d}/`, `http://www.${d}/`]) if (ok.includes(want)) return want;
  return null;
}

/** A site's host: `sc-domain:x.com` (the whole domain) or the URL prefix's host. */
const siteHost = (u: string) => { if (u.startsWith("sc-domain:")) return u.slice(10); try { return new URL(u).hostname; } catch { return ""; } };

/** Every site this sign-in can read, as candidates; a domain property ranks before the URL prefixes of the same site. */
export function siteCandidates(domains: readonly string[], sites: { siteUrl: string; permissionLevel?: string }[]): Candidate[] {
  const ok = sites.filter(s => s.permissionLevel !== "siteUnverifiedUser").map(s => s.siteUrl);
  const all = ok.map(u => ({ id: u, name: u.startsWith("sc-domain:") ? `${u.slice(10)} (domain)` : u, uri: u, match: matchHost(siteHost(u), domains) }));
  // the domain property covers its prefixes: when it matches, the prefixes of the same site aren't a second choice
  const domainExact = all.filter(c => c.match === "exact" && c.id.startsWith("sc-domain:"));
  return ranked(domainExact.length ? all.filter(c => !(c.match === "exact" && !c.id.startsWith("sc-domain:"))) : all);
}

type GscRow = { keys: string[]; clicks: number; impressions: number; position: number };
const gscRow = (r: GscRow) => ({ day: r.keys[0], page: r.keys[1], query: r.keys[2], device: (r.keys[3] ?? "").toLowerCase(), country: (r.keys[4] ?? "").toUpperCase(),
  clicks: Math.round(r.clicks), impressions: Math.round(r.impressions), position_weighted: r.position * r.impressions });

/** The same rows as `pull`, for any range (YYYY-MM-DD), a day at a time: Google's top 25,000 rows of each day. */
export async function gscRange(o: PullContext, from: string, to: string): Promise<Record<string, unknown>[]> {
  o.setAccount(o.target!);
  const rows: Record<string, unknown>[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    const day = new Date(t).toISOString().slice(0, 10);
    const j = await googleGet(o, `/webmasters/v3/sites/${encodeURIComponent(o.target!)}/searchAnalytics/query`, { method: "POST", body: JSON.stringify({
      startDate: day, endDate: day, dimensions: ["date", "page", "query", "device", "country"], rowLimit: ROWS, startRow: 0, dataState: "all" }) });
    for (const r of (j.rows ?? []) as GscRow[]) rows.push(gscRow(r));
  }
  return rows;
}

/** Search Console keeps 16 months: the first day to ask for, from today (YYYY-MM-DD). */
export function gscStart(today: string): string {
  const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 16);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(Number(today.slice(8, 10)), last));
  return d.toISOString().slice(0, 10);
}

export const gsc: Adapter = {
  table: "src_search_daily",
  async candidates(o: PullContext) {
    return siteCandidates(o.domains, ((await googleGet(o, "/webmasters/v3/sites")).siteEntry ?? []) as { siteUrl: string; permissionLevel?: string }[]);
  },
  async pull(o: PullContext) {
    const get = (path: string, init?: RequestInit) => googleGet(o, path, init);
    const site = o.target!;
    o.setAccount(site);
    const end = new Date(), start = new Date(o.since * 1000);
    const rows: Record<string, unknown>[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const j = await get(`/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, { method: "POST", body: JSON.stringify({
        startDate: start.toISOString().slice(0, 10), endDate: end.toISOString().slice(0, 10), dimensions: ["date", "page", "query", "device", "country"],
        rowLimit: ROWS, startRow: page * ROWS, dataState: "all" }) });
      const got = (j.rows ?? []) as GscRow[];
      for (const r of got) rows.push(gscRow(r));
      if (got.length < ROWS) break;
    }
    return rows;
  },
};
