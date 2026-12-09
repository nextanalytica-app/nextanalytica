/**
 * ROAS by ad network, ad account, campaign, ad set and ad (spec 2026-11-30-shopify-pixel, plan 3 Task 3; spec
 * 2026-11-30-ad-level-roas): spend against the revenue credited to it under an attribution model, both in the project's
 * currency.
 *
 * Revenue is credited (attribution.ts) to a visit: its network (`ad_source`, its click id, else its utm_source), its
 * utm_campaign (`ad_campaign`) and its ad hints (`ad_hint`, `ad_gclid`). One path: a visit whose ad is known
 * (ad-resolve.ts) takes that ad's ad set, campaign and account, whatever its utm_campaign says; only a visit with no
 * known ad is matched to the ad account's campaign, `link_campaign`'s links first, then by name, as "<campaign>, ad
 * unknown". A campaign that matches none stays its network's, "<network>, account unknown"; revenue from no ad at all
 * is reported beside the table, never in it.
 *
 * Campaign and account spend is `src_ads_daily`'s, always. By ad set or ad, each ad's is `src_ads_ad_daily`'s and the
 * rest of its campaign's is "<campaign>, no ads" (Performance Max and other campaigns without ads), so the totals stay
 * the campaigns'.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { resolveAd, type AdRow, type GclidRow } from "./ad-resolve.ts";
import { attributedFrom } from "./attribution.ts";
import { AD_DIMS, AD_ROAS_METRICS } from "./catalog.ts";
import { PAID, withFx } from "./compile.ts";
import { checkSpec, SpecError, type ProjectContext, type SpecInput } from "./spec.ts";
import type { Answer } from "./query.ts";

export { AD_DIMS } from "./catalog.ts";
export { resolveAd, type AdRow, type GclidRow } from "./ad-resolve.ts";

type AdDim = (typeof AD_DIMS)[number];
/** An ad set or an ad: by id when it is one; a label ("<campaign>, no ads", `id` '') by `of`, its campaign's key, so two with one name stay two rows. */
type Named = { id: string; name: string; of?: string };
type Key = { source: string; account: string; campaign: string; ad_set: Named; ad: Named };
/** Spend and the platform's numbers, money in the project's currency; `days`, the period's spend by day. */
type Sums = { spend: number; impressions: number; clicks: number; pp: number; ppv: number; days: Map<string, number> };
type SpendDay = { source: string; account: string; campaign_id: string; campaign: string; day: string; spend: number; impressions: string; clicks: string; pp: number; ppv: number };

const round = (n: number) => Math.round(n * 100) / 100;
const ratio = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 10_000) / 10_000 : null);
const empty = (): Sums => ({ spend: 0, impressions: 0, clicks: 0, pp: 0, ppv: 0, days: new Map() });
/** Adds a day's (or another part's) numbers into `s`; `sign` -1 takes them out. */
function addInto(s: Sums, x: { spend: number; impressions: number | string; clicks: number | string; pp: number; ppv: number; day?: string; days?: Map<string, number> }, sign = 1) {
  s.spend += sign * Number(x.spend); s.impressions += sign * Number(x.impressions); s.clicks += sign * Number(x.clicks); s.pp += sign * Number(x.pp); s.ppv += sign * Number(x.ppv);
  for (const [d, v] of x.days ?? (x.day ? [[x.day, Number(x.spend)] as const] : [])) s.days.set(d, (s.days.get(d) ?? 0) + sign * v);
}
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86_400_000);

export async function runAdRoas(ch: ClickHouseClient, input: SpecInput, ctx: ProjectContext): Promise<Answer> {
  const dims = (input.dimensions ?? []) as AdDim[];
  const asked = input.metrics ?? [];
  const bad = asked.find(m => !AD_ROAS_METRICS.includes(m));
  if (bad) throw new SpecError(`By ${dims.join(", ")}, ask ${AD_ROAS_METRICS.join(", ")} only (not ${bad}).`);
  if (!ctx.currency) throw new SpecError("This project has no currency set.", "Set it in Tracking: ROAS compares money in one currency.");
  // the attributed revenue's checks (model, window, period) are the revenue query's
  // filters aren't applied on this path yet: refused rather than ignored
  if ((Array.isArray(input.filters) ? input.filters.length : Object.keys(input.filters ?? {}).length) > 0)
    throw new SpecError(`By ${dims.join(", ")}, filters aren't applied yet.`, "Ask without filters; every network, account, campaign and ad is in the answer.");
  // order by any metric asked (the revenue query below knows revenue only)
  const order = (Array.isArray(input.order) ? input.order[0] : input.order) as { metric: string; dir?: "asc" | "desc" } | undefined;
  if (order && !asked.includes(order.metric)) throw new SpecError(`order.metric "${order.metric}" must be one of the metrics asked for.`);
  const r = checkSpec({ ...input, metrics: ["revenue"], dimensions: [], filters: [], in_project_currency: true, compare: "none", order: undefined } as SpecInput, ctx);
  const a = r.attribution!;
  const params = { project: ctx.projectId, from: r.period.from, to: r.period.to, pcur: r.currency!, window: a.window_days,
    sfrom: new Date(Date.parse(r.period.from + "T00:00:00Z") - a.window_days * 86_400_000).toISOString().slice(0, 10) };
  const q = async <T>(query: string, p: Record<string, unknown> = params) => ((await (await ch.query({ format: "JSON", query_params: p, query })).json()) as { data: T[] }).data;
  const inPeriod = "project_id = {project:String} AND day BETWEEN {from:Date} AND {to:Date}";
  const sums = "toString(day) AS day, sum(spend_micros * __fx) / 1e6 AS spend, sum(impressions) AS impressions, sum(clicks) AS clicks";
  const campDays = await q<SpendDay>(`SELECT toString(source) AS source, toString(account_id) AS account, toString(campaign_id) AS campaign_id, toString(campaign_name) AS campaign, ${sums},
      sum(platform_conversions) AS pp, sum(platform_conversion_value_micros * __fx) / 1e6 AS ppv
     FROM ${withFx(`SELECT *, {pcur:String} AS __pc FROM src_ads_daily FINAL WHERE ${inPeriod}`)} GROUP BY source, account, campaign_id, campaign, day`);
  // the ads seen from the window's first day: a visit before the period still names its ad; spend counts in the period only
  const adDays = await q<SpendDay & { ad_set_id: string; ad_set: string; ad_id: string; name: string }>(`SELECT toString(source) AS source, toString(account_id) AS account, toString(campaign_id) AS campaign_id,
      toString(campaign_name) AS campaign, toString(ad_set_id) AS ad_set_id, toString(ad_set_name) AS ad_set, toString(ad_id) AS ad_id, toString(ad_name) AS name, ${sums},
      sum(platform_purchases) AS pp, sum(platform_purchase_value_micros * __fx) / 1e6 AS ppv
     FROM ${withFx(`SELECT *, {pcur:String} AS __pc FROM src_ads_ad_daily FINAL WHERE project_id = {project:String} AND day BETWEEN {sfrom:Date} AND {to:Date}`)}
     GROUP BY source, account, campaign_id, campaign, ad_set_id, ad_set, ad_id, name, day`);
  // each credited gclid's ad, joined here (a list of them as a parameter would outgrow the request's URL); '' when none
  const rev = await q<{ ad_source: string; ad_campaign: string; ad_hint: string; ad_gclid: string; unknown: number; revenue: number; refs: string[]; g_hit: number } & { [k in `g_${keyof GclidRow}`]: string }>(
    `SELECT ad_source, ad_campaign, ad_hint, ad_gclid, attributed_channel = 'Unattributed' AS unknown, sum(amount_micros * __fx) / 1e6 AS revenue, groupUniqArray(ref_id) AS refs,
       g_gclid != '' AS g_hit, g_account, g_campaign_id, g_ad_set_id, g_ad_id
     FROM ${withFx(`SELECT *, {pcur:String} AS __pc FROM ${attributedFrom(a)} WHERE ${inPeriod} AND ${PAID}`)} AS r
     LEFT JOIN (SELECT gclid AS g_gclid, any(toString(account_id)) AS g_account, any(toString(campaign_id)) AS g_campaign_id, any(toString(ad_set_id)) AS g_ad_set_id, any(toString(ad_id)) AS g_ad_id
       FROM src_gclid_ads FINAL WHERE project_id = {project:String} AND day BETWEEN {sfrom:Date} AND {to:Date} GROUP BY gclid) AS g ON g.g_gclid = r.ad_gclid
     GROUP BY ad_source, ad_campaign, ad_hint, ad_gclid, unknown, g_gclid, g_account, g_campaign_id, g_ad_set_id, g_ad_id`);
  const gclids = new Map<string, GclidRow>(rev.filter(x => Number(x.g_hit)).map(x => [x.ad_gclid, { account: x.g_account, campaign_id: x.g_campaign_id, ad_set_id: x.g_ad_set_id, ad_id: x.g_ad_id }]));

  // campaigns by id, named as on their latest day; every name they had matches a utm_campaign
  const ck = (source: string, account: string, campaign_id: string) => [source, account, campaign_id].join("\u0000");
  const camps = new Map<string, { source: string; account: string; campaign_id: string; name: string; last: string; names: Set<string>; sums: Sums }>();
  for (const x of campDays) {
    const c = camps.get(ck(x.source, x.account, x.campaign_id)) ?? { source: x.source, account: x.account, campaign_id: x.campaign_id, name: x.campaign, last: "", names: new Set<string>(), sums: empty() };
    if (x.day >= c.last) { c.name = x.campaign; c.last = x.day; }
    c.names.add(x.campaign.toLowerCase()); addInto(c.sums, x); camps.set(ck(x.source, x.account, x.campaign_id), c);
  }
  // ads by id, named as on their latest day
  const ads = new Map<string, AdRow & { last: string; sums: Sums }>();
  for (const x of adDays) {
    const k = [ck(x.source, x.account, x.campaign_id), x.ad_set_id, x.ad_id].join("\u0000");
    const ad = ads.get(k) ?? { source: x.source, account: x.account, campaign_id: x.campaign_id, campaign: x.campaign, ad_set_id: x.ad_set_id, ad_set: x.ad_set, ad_id: x.ad_id, name: x.name, last: "", sums: empty() };
    if (x.day >= ad.last) Object.assign(ad, { campaign: x.campaign, ad_set: x.ad_set, name: x.name, last: x.day });
    if (x.day >= r.period.from) addInto(ad.sums, x);
    ads.set(k, ad);
  }
  const adList = [...ads.values()];

  /** `hidden`: a cent-sized "<campaign>, no ads", in the totals but not a row. */
  type Row = Sums & { key: Key; revenue: number; refs: Set<string>; hidden?: boolean };
  const rows = new Map<string, Row>();
  const part = (d: AdDim, k: Key) => (d === "ad_source" ? k.source : d === "ad_account" ? k.account : d === "ad_campaign" ? k.campaign : k[d].id || `${k[d].of ?? ""}\u0000${k[d].name}`);
  const add = (k: Key, s: Sums | null, revenue = 0, refs: string[] = [], hidden = false) => {
    const id = dims.map(d => part(d, k)).join("\u0000"), row = rows.get(id) ?? { ...empty(), key: k, revenue: 0, refs: new Set<string>() };
    if (s) addInto(row, s);
    if (hidden) row.hidden = true;
    row.revenue += revenue; for (const x of refs) row.refs.add(x);
    rows.set(id, row);
  };
  const named = (id: string, name: string): Named => ({ id, name: name || id });
  const label = (name: string, of = ""): Named => ({ id: "", name, of });
  const keyOfAd = (ad: AdRow): Key => ({ source: ad.source, account: ad.account, campaign: camps.get(ck(ad.source, ad.account, ad.campaign_id))?.name ?? ad.campaign,
    ad_set: named(ad.ad_set_id, ad.ad_set), ad: named(ad.ad_id, ad.name) });

  // spend: each campaign, or by ad set or ad, its ads and the rest of it; Meta counts purchases by ad only
  const adLevel = dims.includes("ad_set") || dims.includes("ad");
  const inPeriodAds = adList.filter(ad => ad.sums.days.size > 0);
  let small = false;
  const over: string[] = [];
  if (adLevel) for (const ad of inPeriodAds) add(keyOfAd(ad), ad.sums);
  for (const c of camps.values()) {
    const mine = inPeriodAds.filter(ad => ad.source === c.source && ad.account === c.account && ad.campaign_id === c.campaign_id);
    const own: Sums = { ...c.sums, days: new Map(c.sums.days) };
    if (c.source === "meta") { own.pp = mine.reduce((n, ad) => n + ad.sums.pp, 0); own.ppv = mine.reduce((n, ad) => n + ad.sums.ppv, 0); }
    if (!adLevel) { add({ source: c.source, account: c.account, campaign: c.name, ad_set: label(""), ad: label("") }, own); continue; }
    for (const ad of mine) addInto(own, ad.sums, -1);
    const rest = label(`${c.name}, no ads`, ck(c.source, c.account, c.campaign_id)), left = Math.abs(own.spend);
    // a remainder under 0.5% of the campaign and under 1 (each day's rounding, a day restated between the two reports) is in the totals, not a row
    const tiny = left < 0.005 || (left < 0.005 * Math.abs(c.sums.spend) && left < 1);
    if (tiny && left >= 0.005) small = true;
    if (!tiny && own.spend < 0) over.push(`${c.name}'s ads add up to ${round(left)} ${r.currency} more than the campaign as synced`);
    add({ source: c.source, account: c.account, campaign: c.name, ad_set: rest, ad: rest }, own, 0, [], tiny);
  }

  // revenue: a known ad decides the campaign; else link_campaign's links, then the name
  const links = ctx.campaignLinks ?? [];
  let notAd = 0, all = 0, known = 0;
  // each campaign's revenue and the part of it that reached a known ad
  const shares = new Map<string, { name: string; revenue: number; reached: number }>();
  const share = (k: string, name: string, v: number, onAd: boolean) => {
    const c = shares.get(k) ?? { name, revenue: 0, reached: 0 };
    c.revenue += v; if (onAd) c.reached += v; shares.set(k, c);
  };
  for (const x of rev) {
    const v = Number(x.revenue);
    all += v; if (!Number(x.unknown)) known += v;
    if (!x.ad_source) { notAd += v; continue; }
    const ad = resolveAd(x.ad_hint, x.ad_gclid, x.ad_source, adList, gclids);
    if (ad) { const k = keyOfAd(ad); share(ck(ad.source, ad.account, ad.campaign_id), k.campaign, v, true); add(k, null, v, x.refs); continue; }
    // a gclid Google names a campaign for but no ad we have (no ad_group_ad on the click, an ad not synced): its campaign
    const g = x.ad_source === "gads" ? gclids.get(x.ad_gclid) : undefined;
    const utm = x.ad_campaign.toLowerCase();
    const link = links.find(l => l.source === x.ad_source && l.utm_campaign.toLowerCase() === utm);
    const hit = (g && camps.get(ck("gads", g.account, g.campaign_id)))
      || [...camps.values()].find(c => c.source === x.ad_source && (link ? c.campaign_id === link.campaign_id : c.names.has(utm)));
    const account = hit ? hit.account : `${x.ad_source}, account unknown`, campaign = hit ? hit.name : x.ad_campaign;
    const unknown = label(`${campaign || account}, ad unknown`, hit ? ck(hit.source, hit.account, hit.campaign_id) : ck(x.ad_source, account, campaign));
    if (hit) share(ck(hit.source, hit.account, hit.campaign_id), hit.name, v, false);
    add({ source: x.ad_source, account, campaign, ad_set: unknown, ad: unknown }, null, v, x.refs);
  }

  // an ad set's or ad's name, with its id when another in the answer has the same name
  const ids = new Map<string, Set<string>>();
  for (const row of rows.values()) for (const d of ["ad_set", "ad"] as const) if (row.key[d].id) ids.set(`${d}\u0000${row.key[d].name}`, (ids.get(`${d}\u0000${row.key[d].name}`) ?? new Set()).add(row.key[d].id));
  const shown = (d: AdDim, k: Key) => {
    if (d !== "ad_set" && d !== "ad") return part(d, k);
    const n = k[d];
    return n.id && (ids.get(`${d}\u0000${n.name}`)?.size ?? 0) > 1 ? `${n.name} (${n.id})` : n.name;
  };
  const value = (x: Row): Record<string, number | null> => {
    const on = [...x.days].filter(([, s]) => s >= 0.005).map(([d]) => d).sort(), orders = x.refs.size;
    return { roas: ratio(x.revenue, x.spend), revenue: round(x.revenue), spend: round(x.spend), orders, cost_per_order: orders && x.spend > 0 ? round(x.spend / orders) : null,
      impressions: x.impressions, clicks: x.clicks, platform_purchases: round(x.pp), platform_roas: ratio(x.ppv, x.spend),
      days_with_spend: on.length, days_since_spend: on.length ? daysBetween(on[on.length - 1]!, ctx.today) : null };
  };
  const pick = (v: Record<string, number | null>) => Object.fromEntries(asked.map(m => [m, { value: v[m] ?? null }]));
  // the asked order (none last), else spend first: an ad that spent much and earned nothing is the one to see
  const values = new Map([...rows.values()].map(x => [x, value(x)])), sign = order?.dir === "asc" ? 1 : -1;
  const list = [...rows.values()].sort((x, y) => {
    const a = order ? values.get(x)![order.metric] ?? null : null, b = order ? values.get(y)![order.metric] ?? null : null;
    if (a !== b) return a === null ? 1 : b === null ? -1 : sign * (a - b);
    return y.spend - x.spend || y.revenue - x.revenue;
  });
  const total: Row = { ...empty(), key: { source: "", account: "", campaign: "", ad_set: label(""), ad: label("") }, revenue: 0, refs: new Set() };
  for (const x of list) { addInto(total, x); total.revenue += x.revenue; for (const id of x.refs) total.refs.add(id); }
  const visible = list.filter(x => !x.hidden), shownRows = visible.slice(0, r.spec.limit);
  // campaigns with ads and revenue: how much of it reached one (a low share is a missing parameter, not bad ads)
  const withAds = new Set(adList.map(ad => ck(ad.source, ad.account, ad.campaign_id)));
  const reach = [...shares].filter(([k, c]) => withAds.has(k) && c.revenue > 0).map(([, c]) => c).sort((x, y) => y.revenue - x.revenue);
  // by ad: the Meta ads shown whose link lacks ad_{{ad.id}} in each account's latest snapshot, delivering or not; no snapshot (or a failed read), no note
  const metaIds = dims.includes("ad") ? shownRows.filter(x => x.key.source === "meta" && x.key.ad.id).map(x => x.key.ad.id) : [];
  const untagged = new Set(metaIds.length ? (await q<{ ad_id: string }>(`SELECT DISTINCT ad_id FROM src_ads_meta_tags FINAL
      WHERE project_id = {project:String} AND tagged = 0 AND ad_id IN {ads:Array(String)}
        AND (account_id, synced_at) IN (SELECT account_id, max(synced_at) FROM src_ads_meta_tags FINAL WHERE project_id = {project:String} GROUP BY account_id)`,
    { ...params, ads: metaIds }).catch(() => [])).map(x => x.ad_id) : []);
  const bare = shownRows.filter(x => x.key.source === "meta" && untagged.has(x.key.ad.id)).map(x => shown("ad", x.key));
  const coverage = all > 0 ? Math.round((known / all) * 1000) / 1000 : null;
  const model = { last_click: "last click (the last visit that isn't Direct, else Direct)", first_click: "first click", linear: "linear (equal shares of every visit)" }[a.model];
  return {
    period: r.period, more: visible.length > (r.spec.limit ?? 20),
    rows: shownRows.map(x => ({ dims: Object.fromEntries(dims.map(d => [d, shown(d, x.key)])), values: pick(values.get(x)!) })),
    totals: pick(value(total)),
    attribution: { model: a.model, window_days: a.window_days, coverage },
    notes: [
      `Period ${r.period.from} to ${r.period.to}, in the project's time zone. Money is in ${r.currency}, at the European Central Bank's rate of each day.`,
      `Revenue is credited by ${model}, over the ${a.window_days} days before each order${coverage === null ? "." : `; ${Math.round(coverage * 100)}% of it has a known journey.`}`,
      `A visit's ad (Meta's utm_content ad_<id>, or the name of exactly one ad; Google's gclid) decides its ad set, campaign and account. A visit with no known ad is matched to the ad account's campaign by link_campaign's links, then by name, as "<campaign>, ad unknown"; one that matches none is "<network>, account unknown".`,
      ...(reach.length ? [`Each campaign's revenue that reached a known ad: ${reach.slice(0, 20).map(c => `${c.name} ${Math.round((c.reached / c.revenue) * 100)}%`).join(", ")}${reach.length > 20 ? `, and ${reach.length - 20} more` : ""}. A campaign with little of its revenue on its ads is missing the ad parameter, not proof its ads are bad.`] : []),
      ...(bare.length ? [`These Meta ads don't carry utm_content=ad_{{ad.id}}, so their revenue can't reach them (it is "<campaign>, ad unknown") and their ROAS here says nothing: ${bare.slice(0, 20).join(", ")}${bare.length > 20 ? `, and ${bare.length - 20} more` : ""}.`] : []),
      ...(adLevel ? [`Spend no ad carries is "<campaign>, no ads": Performance Max and other campaigns without ads, so the totals are the campaigns'.`] : []),
      ...(small ? [`An ad's spend may differ from its campaign's by under 0.5% (and under 1 ${r.currency}): such remainders are in the totals, not rows.`] : []),
      ...(over.length ? [`${over.slice(0, 10).join("; ")}${over.length > 10 ? `; and ${over.length - 10} more` : ""}: the two reports were read apart, so its "<campaign>, no ads" is negative.`] : []),
      ...(notAd > 0 ? [`${round(notAd)} ${r.currency} of revenue came from no ad (or no known visit) and isn't in this table.`] : []),
    ],
  };
}
