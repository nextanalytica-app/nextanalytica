/**
 * A visit's ad (spec 2026-11-30-ad-level-roas "The visit's ad"), decided at query time from the credited visit's hints
 * (attribution.ts): Meta's from its utm_content, `ad_<id>` or the name of exactly one ad; Google's from its gclid, which
 * `src_gclid_ads` names the ad of. Anything else is no ad, and the visit stays at campaign level (roas.ts).
 */

/** An ad as `src_ads_ad_daily` last named it: its account, campaign, ad set and name. */
export interface AdRow { source: string; account: string; campaign_id: string; campaign: string; ad_set_id: string; ad_set: string; ad_id: string; name: string }
/** A gclid's ad, from `src_gclid_ads`. */
export interface GclidRow { account: string; campaign_id: string; ad_set_id: string; ad_id: string }

const AD_ID = /^ad_(\d{6,20})$/;

/** The visit's ad among `ads` (the period's, with the window before it), or null when it isn't known. */
export function resolveAd(hint: string, gclid: string, source: string, ads: AdRow[], gclids: Map<string, GclidRow>): AdRow | null {
  if (source === "gads") {
    const g = gclid ? gclids.get(gclid) : undefined;
    return g ? ads.find(a => a.source === "gads" && a.account === g.account && a.ad_set_id === g.ad_set_id && a.ad_id === g.ad_id) ?? null : null;
  }
  const h = hint.trim();
  if (source !== "meta" || !h) return null;
  const id = AD_ID.exec(h)?.[1];
  if (id) return ads.find(a => a.source === "meta" && a.ad_id === id) ?? null;
  // a name names an ad only when one ad has it: two would be a guess
  const named = ads.filter(a => a.source === "meta" && a.name.toLowerCase() === h.toLowerCase());
  return named.length === 1 ? named[0]! : null;
}
