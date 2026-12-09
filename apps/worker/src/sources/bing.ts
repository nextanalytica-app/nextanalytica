/**
 * Bing Webmaster Tools: clicks, impressions and average position in Bing, by query and by page, for the project's site.
 * The person connects with their own API key (Bing Webmaster Tools: Settings, API access); no app of ours. The site is
 * chosen as choice.ts says, from the verified sites the key can read. Bing's API gives weekly points, updated once a
 * week (GetQueryStats, GetPageStats), so a row's day is the start of Bing's week; the last 30 days are read again on
 * each sync.
 */
import type { Adapter, PullContext } from "./sync.ts";
import { matchHost, ranked, type Candidate } from "./choice.ts";

const BASE = "https://ssl.bing.com/webmaster/api.svc/json";

/** One Bing Webmaster call with the person's key; a refused key means connect again. */
async function bing(o: PullContext, method: string, params: Record<string, string> = {}) {
  const key = String(o.token.api_key ?? "");
  const r = await o.http(`${o.base ?? BASE}/${method}?${new URLSearchParams({ ...params, apikey: key })}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
  if (r.status === 401 || r.status === 403) throw Object.assign(new Error("Bing refused the API key: connect it again with a new key"), { auth: true });
  const j = await r.json().catch(() => ({})) as { d?: unknown; Message?: string; ErrorCode?: number };
  // Bing answers a wrong key with 400 and an ApiFault ("InvalidApiKey"); any other fault is passed on
  if (!r.ok) throw Object.assign(new Error(/key/i.test(String(j.Message ?? "")) ? "Bing refused the API key: connect it again with a new key" : `Bing answered ${r.status}`), { auth: /key/i.test(String(j.Message ?? "")) });
  return j.d;
}

/** Bing's `/Date(1316156400000-0700)/`, as the date it names in its own offset. */
export function bingDay(v: unknown): string | null {
  const m = /\/Date\((-?\d+)([+-]\d{4})?\)\//.exec(String(v ?? ""));
  if (!m) return null;
  const off = m[2] ? (m[2][0] === "-" ? -1 : 1) * (Number(m[2].slice(1, 3)) * 60 + Number(m[2].slice(3, 5))) : 0;
  return new Date(Number(m[1]) + off * 60_000).toISOString().slice(0, 10);
}

const host = (u: string) => { try { return new URL(u).hostname; } catch { return ""; } };

export const bingWebmaster: Adapter = {
  table: "src_bing_daily",
  async candidates(o) {
    const sites = ((await bing(o, "GetUserSites")) ?? []) as { Url?: string; IsVerified?: boolean }[];
    const out: Candidate[] = sites.filter(s => s.Url && s.IsVerified !== false).map(s => ({ id: s.Url!, name: s.Url!, uri: s.Url!, match: matchHost(host(s.Url!), o.domains) }));
    return ranked(out);
  },
  async pull(o) {
    const site = o.target!, since = new Date(o.since * 1000).toISOString().slice(0, 10);
    o.setAccount(site);
    type Stat = { Query?: string; Clicks?: number; Impressions?: number; AvgImpressionPosition?: number; Date?: string };
    const rows: Record<string, unknown>[] = [];
    for (const [method, as] of [["GetQueryStats", "query"], ["GetPageStats", "page"]] as const) {
      for (const x of ((await bing(o, method, { siteUrl: site })) ?? []) as Stat[]) {
        const day = bingDay(x.Date);
        if (!day || day < since || !x.Query) continue;
        const impressions = Math.round(Number(x.Impressions ?? 0)), position = Number(x.AvgImpressionPosition ?? 0);
        rows.push({ day, page: as === "page" ? x.Query : "", query: as === "query" ? x.Query : "", clicks: Math.round(Number(x.Clicks ?? 0)), impressions,
          position_weighted: position > 0 ? position * impressions : 0 });
      }
    }
    return rows;
  },
};
