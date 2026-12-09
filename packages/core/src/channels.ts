/**
 * Where a visit came from, in the fixed channel taxonomy of DATA-ARCHITECTURE §7.6: Paid search, Paid social,
 * AI assistants, Organic search, Organic social, Email, Referral, Display, Affiliates, Direct, Other. One file of rules,
 * next to the bot list (bots.ts), so the edge stamps every event the same way.
 *
 * The order of the rules: the ad click id and `utm_medium` first (what the site's own links say), then the referrer
 * lists (what the browser says). A visit with a medium is classified by the medium and its source alone; only a
 * visit without one falls to the referrer.
 *
 * Lists, and how to refresh them: the hosts are the services' own (checked by hand on 2026-11-16 against GA4's default
 * channel group source lists for search, social and email, and each AI assistant's own domain). Add a host where its
 * kind is listed; a new AI assistant also needs its `ai_source` name.
 */
export type Channel = "Paid search" | "Paid social" | "AI assistants" | "Organic search" | "Organic social" | "Email" | "Referral" | "Display" | "Affiliates" | "Direct" | "Other";
export const CHANNELS: readonly Channel[] = ["Paid search", "Paid social", "AI assistants", "Organic search", "Organic social", "Email", "Referral", "Display", "Affiliates", "Direct", "Other"];

/**
 * Ad click ids by the network that adds them. `fbclid` is left out on purpose: Facebook adds it to every outbound link,
 * paid or not, so a Facebook visit is classified by its medium or its referrer. `srsltid` is Google's free shopping
 * listings, not an ad.
 */
const PAID_SEARCH_IDS = new Set(["gclid", "gbraid", "wbraid", "msclkid", "dclid"]);
const PAID_SOCIAL_IDS = new Set(["ttclid", "li_fat_id", "twclid", "rdt_cid", "scclid", "epik"]);

/** ChatGPT Ads' click id (its landing pages carry `oppref`): an ad shown in an AI assistant, so paid, and ChatGPT's. */
const AI_AD_IDS: Record<string, string> = { oppref: "chatgpt" };

/** AI assistants by host (the referrer's, or a `utm_source` such as ChatGPT's `chatgpt.com`), with their `ai_source` name. */
const AI: [RegExp, string][] = [
  [/(^|\.)(chatgpt\.com|chat\.openai\.com|openai\.com)$|^(chatgpt|openai)$/, "chatgpt"], [/(^|\.)perplexity\.ai$|^perplexity$/, "perplexity"],
  [/(^|\.)claude\.ai$|^claude$/, "claude"], [/^(gemini|bard)\.google\.com$|^gemini$/, "gemini"],
  [/^copilot\.microsoft\.com$|(^|\.)copilot\.cloud\.microsoft$|^copilot$/, "copilot"], [/(^|\.)chat\.deepseek\.com$|^deepseek$/, "deepseek"],
  [/(^|\.)grok\.com$|^grok$/, "grok"], [/(^|\.)meta\.ai$|^meta_ai$/, "meta_ai"], [/(^|\.)chat\.mistral\.ai$|^mistral$/, "mistral"], [/(^|\.)you\.com$/, "you"],
  [/(^|\.)phind\.com$/, "phind"],
];
const SEARCH = /(^|\.)(google|bing|yahoo|yandex|baidu|ecosia|naver|seznam|sogou|daum)\.[a-z.]+$|(^|\.)(duckduckgo\.com|search\.brave\.com|startpage\.com|qwant\.com|so\.com|aol\.com|ask\.com|mojeek\.com)$/;
const SEARCH_SOURCE = /^(google|bing|yahoo|yandex|baidu|ecosia|duckduckgo|naver|brave)$/;
const SOCIAL = /(^|\.)(facebook\.com|fb\.com|instagram\.com|linkedin\.com|lnkd\.in|t\.co|twitter\.com|x\.com|reddit\.com|youtube\.com|youtu\.be|tiktok\.com|pinterest\.[a-z.]+|threads\.net|bsky\.app|vk\.com|t\.me|telegram\.org|whatsapp\.com|wa\.me|discord\.com|quora\.com|news\.ycombinator\.com|snapchat\.com|tumblr\.com|weibo\.com|mastodon\.social)$/;
const SOCIAL_SOURCE = /^(facebook|fb|instagram|ig|meta|linkedin|twitter|x|reddit|youtube|tiktok|pinterest|threads|bluesky|vk|telegram|whatsapp|discord|snapchat)$/;
const WEBMAIL = /^(mail\.google\.com|outlook\.live\.com|outlook\.office(365)?\.com|mail\.yahoo\.com|mail\.proton\.me|mail\.yandex\.[a-z]+|webmail\..+)$/;

const PAID_MEDIUM = /^(.*cp.*|ppc|retargeting|paid.*)$/;
const SOCIAL_MEDIUM = /^(social|social-network|social-media|sm|social network|social media|organic[-_ ]?social)$/;
const EMAIL = /^(e[-_ ]?mail|newsletter)$/;
const DISPLAY = /^(display|banner|expandable|interstitial|cpm)$/;
const AFFILIATE = /^affiliates?$/;

/**
 * The ad click ids a landing page can carry, as the tag reads them (packages/tracker browser.ts CLICK_IDS): the first
 * one present is the `clickIdKind` classify takes, so an order's landing page names its channel as the tag names a visit's.
 */
export const CLICK_IDS = ["gclid", "gbraid", "wbraid", "msclkid", "dclid", "fbclid", "ttclid", "li_fat_id", "twclid", "srsltid", "oppref"] as const;
/** The first click id in a URL's query, or "". */
export const clickIdOf = (url: string) => { try { const q = new URL(url).searchParams; return CLICK_IDS.find(k => q.get(k)) ?? ""; } catch { return ""; } };

/**
 * The ad network a visit came from, as the ad sources' kind (`src_ads_daily.source`), for ROAS by network, account and
 * campaign (plan 2026-11-30-shopify-pixel-3): its click id first, else its `utm_source`; "" when it wasn't an ad's.
 */
export const AD_SOURCES: { kind: string; ids: string[]; sources: RegExp }[] = [
  { kind: "gads", ids: ["gclid", "gbraid", "wbraid", "dclid"], sources: /^(google|google_ads|adwords)$/ },
  { kind: "meta", ids: ["fbclid"], sources: /^(facebook|fb|instagram|ig|meta)$/ },
  { kind: "msads", ids: ["msclkid"], sources: /^(bing|microsoft|msads)$/ },
  { kind: "tt", ids: ["ttclid"], sources: /^tiktok$/ },
  { kind: "li", ids: ["li_fat_id"], sources: /^linkedin$/ },
  { kind: "chatgpt-ads", ids: ["oppref"], sources: /^chatgpt(\.com)?$/ },
];
export const adSourceOf = (clickIdKind: string, utmSource: string) => {
  const s = utmSource.trim().toLowerCase();
  return AD_SOURCES.find(a => a.ids.includes(clickIdKind))?.kind ?? AD_SOURCES.find(a => a.sources.test(s))?.kind ?? "";
};

/** The URL parser every runtime has (the edge, Node), declared here since this package compiles without DOM types (as preview.ts). */
declare class URL { constructor(url: string, base?: string); readonly hostname: string; readonly searchParams: { get(k: string): string | null } }
/** A URL's host without www., or nothing. */
export const hostOf = (url: string) => { try { return url ? new URL(url).hostname.toLowerCase().replace(/^www\./, "") : ""; } catch { return ""; } };

/** Which AI assistant a host or a source names, or "". */
export const aiSourceOf = (x: string) => AI.find(([re]) => re.test(x.toLowerCase().replace(/^www\./, "")))?.[1] ?? "";

/**
 * What people call an assistant in their own words, past `aiSourceOf`'s names and hosts. Whole words only, so
 * "googled" or "bing search" never name one (Gemini and Copilot need their own names, or "bing chat").
 */
const HEARD: [RegExp, string][] = [
  [/ (chat ?gpt|openai|gpt) /, "chatgpt"], [/ (claude|anthropic) /, "claude"], [/ perplexity /, "perplexity"], [/ (gemini|bard) /, "gemini"], [/ (copilot|bing chat) /, "copilot"],
  [/ meta ai /, "meta_ai"],
];

/**
 * Which AI assistant a person's answer to "how did you hear about us?" names, or "" (spec §6): `aiSourceOf` on each
 * word ("Claude.ai", "chatgpt.com"), then the word list on the answer without case or punctuation ("Chat GPT told me",
 * "gpt-4o"). An answer naming two gets one. Stored in a `heard_from` event's `props.heard_ai`, never in `ai_source`.
 */
export function heardAi(answer: string): string {
  const text = answer.toLowerCase();
  for (const word of text.split(/\s+/)) { const ai = aiSourceOf(word.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")); if (ai) return ai; }
  const plain = ` ${text.replace(/[^a-z0-9]+/g, " ").replace(/(\D)(\d)/g, "$1 $2")} `;
  return HEARD.find(([re]) => re.test(plain))?.[1] ?? "";
}

/**
 * The visit's channel and AI assistant, from its entry referrer, its landing UTM tags and the kind of ad click id it
 * landed with (`gclid`, `msclkid`…).
 */
export function classify(referrer: string, utm: { s?: string; m?: string } = {}, clickIdKind = ""): { channel: Channel; ai_source: string } {
  const host = hostOf(referrer);
  const source = (utm.s ?? "").trim().toLowerCase(), medium = (utm.m ?? "").trim().toLowerCase();
  const ai_source = aiSourceOf(source) || aiSourceOf(host);
  const out = (channel: Channel) => ({ channel, ai_source });
  const socialSource = SOCIAL_SOURCE.test(source) || SOCIAL.test(source);
  const searchSource = SEARCH_SOURCE.test(source) || SEARCH.test(source);
  // 1. The ad click id.
  if (AI_AD_IDS[clickIdKind]) return { channel: "Paid search", ai_source: AI_AD_IDS[clickIdKind]! };
  if (PAID_SEARCH_IDS.has(clickIdKind)) return out("Paid search");
  if (PAID_SOCIAL_IDS.has(clickIdKind)) return out("Paid social");
  // 2. The medium the site's link set (with its source).
  if (medium) {
    if (PAID_MEDIUM.test(medium)) return out(socialSource || /social/.test(medium) ? "Paid social" : "Paid search");
    if (ai_source) return out("AI assistants");
    if (medium === "organic") return out("Organic search");
    if (SOCIAL_MEDIUM.test(medium)) return out("Organic social");
    if (EMAIL.test(medium)) return out("Email");
    if (medium === "referral") return out(searchSource || SEARCH.test(host) ? "Organic search" : socialSource || SOCIAL.test(host) ? "Organic social" : "Referral");
    if (DISPLAY.test(medium)) return out("Display");
    if (AFFILIATE.test(medium)) return out("Affiliates");
    return out("Other");
  }
  // 3. The referrer (or a bare source): the lists.
  if (ai_source) return out("AI assistants");
  // Webmail first: mail.google.com is Google's, but nobody searched.
  if (WEBMAIL.test(host)) return out("Email");
  if (SEARCH.test(host) || searchSource) return out("Organic search");
  if (SOCIAL.test(host) || socialSource) return out("Organic social");
  if (EMAIL.test(source)) return out("Email");
  if (host) return out("Referral");
  if (source) return out("Other");
  return out("Direct");
}
