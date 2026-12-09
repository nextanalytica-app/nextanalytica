/**
 * `describe_data` (DATA-ARCHITECTURE §7.7): what an agent should read before it asks for numbers. The catalog (what
 * each metric means), plus this project's own facts: which events and property keys it actually sends, its
 * conversions, how fresh each source is, which ad campaigns can't yet be matched to visits, and the kept window.
 * Postgres facts (conversions, sources, campaign links) are passed in by the caller; ClickHouse facts are read here.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { describeCatalog, HISTORY_SOURCES, type HistorySource } from "./catalog.ts";
import { liveBuild, type ConversionDef } from "./rollup.ts";
import type { ProjectContext } from "./spec.ts";

export interface SourceFact {
  kind: string; status: string; last_success_at: string | null; last_complete_day: string | null; last_error?: string | null;
  /** GA4 and Search Console: their imported history, from its oldest day in toward the oldest day asked for. */
  history?: { state: "pending" | "importing" | "done" | "failed" | "skipped"; from: string | null; target: string | null };
}
export interface ProjectFacts { conversions: (ConversionDef & { label?: string })[]; sources: SourceFact[] }

const addDays = (d: string, n: number) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

/** Each source's imported history in one line, for describe_data and get_context; none without such a source. */
export function historyLine(sources: SourceFact[], keepDays: number): string | undefined {
  // the connection in use: a disconnected one is gone, a skipped one (a second of its kind) imports nothing, and one line per kind (the first given)
  const shown = (x: SourceFact) => !!x.history && x.status !== "disconnected" && x.history.state !== "skipped";
  const used = sources.filter((s, i) => shown(s) && s.kind in HISTORY_SOURCES && sources.findIndex(x => x.kind === s.kind && shown(x)) === i);
  const parts = used.map(s => {
    const h = s.history!, name = HISTORY_SOURCES[s.kind as HistorySource];
    if (!h.from) return `${name} not imported yet (${h.state})`;
    if (h.state === "done") return `${name} from ${h.from}`;
    if (h.state === "failed") return `${name} stopped after errors; reached back to ${h.from}`;
    return `${name} back to ${h.from} so far (importing${h.target ? ` to ${h.target}` : ""})`;
  });
  return parts.length ? `${parts.join("; ")}. Their metrics reach that far; your own visits and events, ${keepDays} days.` : undefined;
}

export async function describeData(ch: ClickHouseClient, ctx: ProjectContext, facts: ProjectFacts) {
  // the kept window, from where the project's data starts when that is later
  const kept = addDays(ctx.today, -(ctx.keepDays - 1)), from = ctx.since && ctx.since > kept ? ctx.since : kept;
  const res = await ch.query({
    query: `SELECT type, name, sum(count) AS n, arraySlice(groupUniqArrayArray(30)(prop_keys), 1, 30) AS props
            FROM r_events_daily WHERE project_id = {project:String} AND day BETWEEN {from:Date} AND {to:Date} AND ${liveBuild()}
            GROUP BY type, name ORDER BY n DESC LIMIT 100`,
    query_params: { project: ctx.projectId, from, to: ctx.today }, format: "JSON",
  });
  const events = ((await res.json()) as { data: { type: string; name: string; n: string; props: string[] }[] }).data
    .map(e => ({ type: e.type, name: e.name || undefined, count: Number(e.n), property_keys: e.props.length ? e.props : undefined }));

  const unmatched = await ch.query({
    query: `SELECT source, campaign_name, sum(spend_micros) / 1e6 AS spend, any(currency) AS currency FROM src_ads_daily FINAL
            WHERE project_id = {project:String} AND day BETWEEN {from:Date} AND {to:Date}
              AND lower(campaign_name) NOT IN (SELECT DISTINCT lower(utm_campaign) FROM r_acquisition_daily WHERE project_id = {project:String} AND day BETWEEN {from:Date} AND {to:Date} AND ${liveBuild()})
              AND campaign_id NOT IN {linked:Array(String)}
              -- a visit's ad decides its campaign (roas.ts): Google's through its gclid, Meta's through utm_content ad_<id>
              AND NOT (source = 'gads' AND campaign_id IN (SELECT campaign_id FROM src_gclid_ads FINAL WHERE project_id = {project:String} AND day BETWEEN {from:Date} AND {to:Date}))
              AND NOT (source = 'meta' AND campaign_id IN (SELECT campaign_id FROM src_ads_ad_daily FINAL WHERE project_id = {project:String} AND source = 'meta' AND day BETWEEN {from:Date} AND {to:Date}
                AND concat('ad_', ad_id) IN (SELECT DISTINCT utm_content FROM sessions WHERE project_id = {project:String} AND day BETWEEN {from:Date} AND {to:Date} AND startsWith(utm_content, 'ad_'))))
            GROUP BY source, campaign_name HAVING spend > 0 ORDER BY spend DESC LIMIT 20`,
    // a campaign linked with link_campaign meets its visits already
    query_params: { project: ctx.projectId, from, to: ctx.today, linked: (ctx.campaignLinks ?? []).map(l => l.campaign_id) }, format: "JSON",
  });
  const campaignGaps = ((await unmatched.json()) as { data: { source: string; campaign_name: string; spend: number; currency: string }[] }).data;

  return {
    project: { today: ctx.today, kept_from: from, keep_days: ctx.keepDays, history: historyLine(facts.sources, ctx.keepDays) },
    ...describeCatalog(),
    conversions: facts.conversions.map(c => ({ key: c.key, label: c.label ?? c.key, rule: c.rule, ...(c.rule.click && c.since ? { counts_from: c.since.slice(0, 10) } : {}) })),
    events,
    sources: facts.sources,
    campaign_gaps: campaignGaps.length ? { note: "Ad campaigns with spend that no visit reaches: no utm_campaign seen on visits has their name, and no visit names one of their ads (a Google gclid, a Meta utm_content ad_<id>); link them with link_campaign so spend meets conversions.", campaigns: campaignGaps } : undefined,
    notes: [
      "Ask query for numbers with names from metrics and dimensions only.",
      "GA4 is in three tables, each its own counts: ga4_sessions and ga4_key_events by source_medium and campaign; ga4_geo_sessions and ga4_geo_key_events by country and device; ga4_pageviews and ga4_entries by ga4_page. GA4 and Search Console metrics reach back as far as project.history says, and take compare \"same_period_last_year\".",
      facts.conversions.length ? "Conversions are this project's own definitions; use them as conversions[key]. A click conversion (rule.click) counts only from its counts_from date, as the tag sent nothing for it before." : "This project has no conversions yet: ask the person what counts (a sign-up, a demo request, a purchase) and save it with set_conversions.",
    ],
  };
}

/** The URL parameters a Meta ad's link needs, so a visit names its ad (ad-resolve.ts); verbatim, for the agent to hand on. */
export const META_AD_URL_PARAMETERS = "utm_source=facebook&utm_medium=paid&utm_campaign={{campaign.name}}&utm_content=ad_{{ad.id}}";

/**
 * get_context's section: Meta ads delivering now whose link lacks `utm_content=ad_{{ad.id}}`, by campaign, from each
 * account's latest sync (an ad it no longer lists keeps an older row and is left out). Null when none, or on no sync.
 */
export async function adsMissingParameter(ch: ClickHouseClient, projectId: string) {
  const res = await ch.query({
    query: `SELECT campaign_name, ad_id, ad_name FROM src_ads_meta_tags FINAL
            WHERE project_id = {project:String} AND delivering = 1 AND tagged = 0
              AND (account_id, synced_at) IN (SELECT account_id, max(synced_at) FROM src_ads_meta_tags FINAL WHERE project_id = {project:String} GROUP BY account_id)
            ORDER BY campaign_name, ad_name, ad_id LIMIT 51`,
    query_params: { project: projectId }, format: "JSON",
  });
  const rows = ((await res.json()) as { data: { campaign_name: string; ad_id: string; ad_name: string }[] }).data;
  if (!rows.length) return null;
  const campaigns: { campaign: string; ads: { id: string; name: string }[] }[] = [];
  for (const r of rows.slice(0, 50)) {
    const c = campaigns.at(-1)?.campaign === r.campaign_name ? campaigns.at(-1)! : campaigns[campaigns.push({ campaign: r.campaign_name, ads: [] }) - 1]!;
    c.ads.push({ id: r.ad_id, name: r.ad_name });
  }
  return { add: META_AD_URL_PARAMETERS, why: "Their visits can't be told from the campaign's, so their orders and ROAS stay at campaign level. Add this to each ad's URL parameters; we never change the ad account.", campaigns, ...(rows.length > 50 ? { more: "and more ads, not listed" } : {}) };
}
