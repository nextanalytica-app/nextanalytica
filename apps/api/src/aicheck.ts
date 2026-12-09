/**
 * The AI visibility check: a free tool on the site (/tools/ai-visibility-check). Anyone types a domain and sees what
 * AI crawlers and assistants get from it, measured from outside, before any script runs: whether robots.txt lets each
 * AI bot in, whether a request that says it's GPTBot gets the page, whether the text is in the HTML, llms.txt, a
 * schema.org description of the business, the tags a chat builds a link card from, a sitemap. No model is asked
 * anything, so a check costs nothing but a few requests. What it can't see, whether the bots actually come and whether
 * assistants send people, is what nextanalytica measures once the site has the tag and the server sender.
 *
 * The site is someone else's, named by anyone, so every request goes through the fenced fetch of the tag check
 * (packages/platform sitecheck.ts, SSRF): https on 443, a host by name, every resolved address public, 3 redirects at
 * most, 8 seconds, 2 MB. Results are kept an hour per domain, and each address may run 10 checks in 10 minutes.
 */
import { get, type Page } from "@nextanalytica/platform/sitecheck";

export type BotPurpose = "training" | "search" | "user_fetch";
export type BotRule = "allowed" | "blocked" | "unspecified";

/**
 * The AI crawlers as robots.txt names them, with why they read: the edge's list (apps/edge/src/bots.ts, AI_BOT_LIST),
 * plus Google-Extended and Applebot-Extended, which are robots.txt tokens only (no crawler of their own) that decide
 * whether Google and Apple may use pages for their models.
 */
export const AI_ROBOTS: [name: string, owner: string, purpose: BotPurpose][] = [
  ["GPTBot", "OpenAI", "training"], ["OAI-SearchBot", "OpenAI", "search"], ["ChatGPT-User", "OpenAI", "user_fetch"],
  ["ClaudeBot", "Anthropic", "training"], ["Claude-SearchBot", "Anthropic", "search"], ["Claude-User", "Anthropic", "user_fetch"],
  ["PerplexityBot", "Perplexity", "search"], ["Perplexity-User", "Perplexity", "user_fetch"],
  ["Google-Extended", "Google", "training"], ["Applebot-Extended", "Apple", "training"],
  ["Meta-ExternalAgent", "Meta", "training"], ["Meta-WebIndexer", "Meta", "search"], ["Meta-ExternalFetcher", "Meta", "user_fetch"],
  ["Amazonbot", "Amazon", "training"], ["Amzn-SearchBot", "Amazon", "search"], ["Amzn-User", "Amazon", "user_fetch"],
  ["MistralAI-Training", "Mistral", "training"], ["MistralAI-Index", "Mistral", "search"], ["MistralAI-User", "Mistral", "user_fetch"],
  ["CCBot", "Common Crawl", "training"], ["Bytespider", "ByteDance", "search"], ["DuckAssistBot", "DuckDuckGo", "user_fetch"],
];

export type CheckKey = "robots" | "index" | "firewall" | "text" | "llms" | "schema" | "card" | "canonical" | "sitemap";
export interface CheckResult { key: CheckKey; pass: boolean; value: string }
export interface AiCheck {
  domain: string;
  /** The home page after redirects. */
  url: string;
  measuredAt: string;
  title: string;
  words: number;
  checks: CheckResult[];
  bots: { name: string; owner: string; purpose: BotPurpose; rule: BotRule }[];
}

/** OpenAI's own string for GPTBot (developers.openai.com/api/docs/bots, checked 2026-11-29). */
const GPTBOT_UA = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.4; +https://openai.com/gptbot";
const BROWSER_UA = "Mozilla/5.0 (compatible; nextanalytica-ai-check/1; +https://nextanalytica.app/tools/ai-visibility-check)";
/** Below this, the page's words likely arrive by JavaScript, which most AI crawlers don't run. */
export const MIN_WORDS = 300;

/** A host name a person could own: no scheme, path, port, IP or local name. Null when it isn't one. */
export function normalizeDomain(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const s = input.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0]!.replace(/:\d+$/, "");
  if (!/^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(s)) return null;
  if (/\.(local|internal|localhost|test|example|invalid)$/.test(s)) return null;
  return s;
}

/** Whether a robots.txt path pattern covers `path`: `*` is any run of characters, a trailing `$` ends the path. */
function robotsMatch(pattern: string, path: string) {
  const anchored = pattern.endsWith("$");
  const body = (anchored ? pattern.slice(0, -1) : pattern).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`).test(path);
}

/**
 * What robots.txt says to each AI bot about the home page, as RFC 9309 reads it: the group naming the bot, else the
 * `*` group; the longest matching pattern wins and a tie goes to Allow; an empty `Disallow:` disallows nothing.
 * No group at all is "unspecified" (allowed, but nothing was decided).
 */
export function robotsRules(txt: string, names = AI_ROBOTS.map(b => b[0])): { name: string; rule: BotRule }[] {
  const groups: { agents: string[]; allow: string[]; disallow: string[] }[] = [];
  let cur: (typeof groups)[number] | null = null;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const i = line.indexOf(":");
    if (i < 0) continue;
    const key = line.slice(0, i).trim().toLowerCase(), v = line.slice(i + 1).trim();
    if (key === "user-agent") {
      if (!cur || cur.allow.length || cur.disallow.length) { cur = { agents: [], allow: [], disallow: [] }; groups.push(cur); }
      cur.agents.push(v.toLowerCase());
    } else if (cur && key === "disallow") cur.disallow.push(v);
    else if (cur && key === "allow") cur.allow.push(v);
  }
  const longest = (patterns: string[]) => Math.max(-1, ...patterns.filter(p => p && robotsMatch(p, "/")).map(p => p.length));
  const star = groups.filter(g => g.agents.includes("*"));
  return names.map(name => {
    const own = groups.filter(g => g.agents.includes(name.toLowerCase()));
    const gs = own.length ? own : star;
    if (!gs.length) return { name, rule: "unspecified" as const };
    const allow = gs.flatMap(g => g.allow), disallow = gs.flatMap(g => g.disallow);
    return { name, rule: longest(disallow) > longest(allow) ? "blocked" as const : "allowed" as const };
  });
}

/** Words a crawler reads without running scripts: the HTML without script, style, svg, template and tags. */
export function visibleWords(html: string): number {
  const text = html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ");
  return text.split(/\s+/).filter(w => /[\p{L}\p{N}]{2,}/u.test(w)).length;
}

const decode = (s: string) => s.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e: string) => e[0] === "#"
  ? String.fromCodePoint(parseInt(e.slice(e[1]?.toLowerCase() === "x" ? 2 : 1), e[1]?.toLowerCase() === "x" ? 16 : 10))
  : ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " } as Record<string, string>)[e.toLowerCase()] ?? m);

function meta(html: string, name: string): string {
  const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*content=["']([^"']*)["']`, "i"))
    ?? html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${name}["']`, "i"));
  return decode(m?.[1] ?? "").replace(/\s+/g, " ").trim();
}

/** The meta names a noindex can come in: every crawler's, Google's and Bing's (whose indexes AI answers draw on), and each AI bot's. */
const INDEX_METAS = new Set(["robots", "googlebot", "bingbot", ...AI_ROBOTS.map(b => b[0].toLowerCase())]);
const attr = (tag: string, name: string) => decode(tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"))?.slice(2).find(v => v !== undefined) ?? "").trim();

/**
 * Where the page asks not to be indexed: a meta robots (or Googlebot's, Bingbot's, an AI bot's) tag, or an X-Robots-Tag
 * header, with noindex or none. Each as "where: what it says"; empty when nothing does.
 */
export function noindex(html: string, headers: Page["headers"][]): string[] {
  const found: string[] = [];
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    const name = attr(tag, "name").toLowerCase(), content = attr(tag, "content");
    if (INDEX_METAS.has(name) && /\b(noindex|none)\b/i.test(content)) found.push(`meta ${name}: ${content}`);
  }
  for (const h of headers) for (const v of [h["x-robots-tag"] ?? []].flat()) if (/\b(noindex|none)\b/i.test(v)) found.push(`X-Robots-Tag: ${v}`);
  return [...new Set(found)];
}

/** The page's canonical address, from its link tag or a Link header, made absolute; empty when it has none. */
export function canonical(html: string, headers: Page["headers"], base: string): string {
  const tag = [...html.matchAll(/<link\b[^>]*>/gi)].map(m => m[0]).find(t => /^canonical$/i.test(attr(t, "rel")));
  const header = [headers.link ?? []].flat().join(",").match(/<([^>]+)>\s*;[^,]*\brel\s*=\s*"?canonical"?/i)?.[1];
  const href = (tag && attr(tag, "href")) || header || "";
  try { return href ? new URL(href, base).href : ""; } catch { return ""; }
}
/** Whether a canonical names the page itself: the same host and path (a trailing slash aside), its query and hash aside. */
const samePage = (a: string, b: string) => { const x = new URL(a), y = new URL(b); return x.host === y.host && x.pathname.replace(/\/$/, "") === y.pathname.replace(/\/$/, ""); };

/** Every @type in the page's JSON-LD, inside @graph too, without a schema.org prefix. */
export function ldTypes(html: string): string[] {
  const ld = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]).join("\n");
  const types: string[] = [];
  for (const m of ld.matchAll(/"@type"\s*:\s*("[^"]*"|\[[^\]]*\])/g)) for (const v of m[1]!.matchAll(/"([^"]*)"/g)) types.push(v[1]!.replace(/^(https?:\/\/schema\.org\/|schema:)/i, ""));
  return [...new Set(types)];
}
/** Types that say who is behind the site: Organization, Person, a business of any kind (most of LocalBusiness's children end in these). */
const WHO = /^(Organization|Corporation|Person|LocalBusiness|OnlineBusiness|OnlineStore|Store|ProfessionalService|NGO|EducationalOrganization|GovernmentOrganization|MedicalOrganization|NewsMediaOrganization)$|(Organization|Business|Store|Service|Shop|Agency|Restaurant|Hotel|Clinic)$/;

/** A page and the hops before it, every one fenced; never throws for an answer, only for a refused or failed request. */
async function follow(start: URL, ua: string, read: Reader): Promise<Page> {
  let url = start, page = await read(url, ua);
  for (let hop = 0; hop < 3 && page.status >= 300 && page.status < 400 && typeof page.headers.location === "string"; hop++) {
    url = new URL(page.headers.location, url);
    page = await read(url, ua);
  }
  return page;
}

type Reader = (u: URL, ua: string) => Promise<Page>;
const fenced: Reader = (u, ua) => get(u, 8_000, 2_000_000, ua);
const ok = async (p: Promise<Page>) => p.catch(() => null);

/** Runs the check. Throws with a sentence a person can read when the home page can't be reached. */
export async function aiCheck(domain: string, o: { read?: Reader; now?: Date } = {}): Promise<AiCheck> {
  const read = o.read ?? fenced;
  let home: Page;
  try { home = await follow(new URL(`https://${domain}/`), BROWSER_UA, read); }
  catch (e) { throw new Error(`We couldn't open https://${domain}: ${(e as Error).message}`); }
  if ([401, 403, 429].includes(home.status)) throw new Error(`https://${domain} refused our request (${home.status}). A firewall that turns away automated requests turns away most AI crawlers too.`);
  if (home.status !== 200) throw new Error(`https://${domain} answered ${home.status}, so there's nothing to check. Try the address your visitors open.`);
  const origin = new URL(home.url).origin;
  const [robots, llms, sitemap, asGpt] = await Promise.all([
    ok(follow(new URL("/robots.txt", origin), BROWSER_UA, read)),
    ok(follow(new URL("/llms.txt", origin), BROWSER_UA, read)),
    ok(follow(new URL("/sitemap.xml", origin), BROWSER_UA, read)),
    ok(follow(new URL(home.url), GPTBOT_UA, read)),
  ]);

  const isText = (p: Page | null) => !!p && p.status === 200 && !/^\s*</.test(p.body);
  const robotsTxt = isText(robots) ? robots!.body : "";
  const rules = robotsRules(robotsTxt);
  const bots = AI_ROBOTS.map(([name, owner, purpose], i) => ({ name, owner, purpose, rule: rules[i]!.rule }));
  // Bytespider is in the table but doesn't fail the check: ByteDance names it Toutiao Search's crawler and says nothing
  // of AI, so a site that shuts it out isn't shutting out an AI assistant
  const shut = bots.filter(b => b.purpose !== "training" && b.name !== "Bytespider" && b.rule === "blocked");
  const words = visibleWords(home.body);
  const types = ldTypes(home.body);
  const who = types.filter(t => WHO.test(t));
  const card = { title: meta(home.body, "og:title") || meta(home.body, "twitter:title"), description: meta(home.body, "og:description") || meta(home.body, "description"), image: meta(home.body, "og:image") || meta(home.body, "twitter:image") };
  const missing = Object.entries(card).filter(([, v]) => !v).map(([k]) => k);
  const noIndex = noindex(home.body, [home.headers, ...(asGpt?.status === 200 ? [asGpt.headers] : [])]);
  const canon = canonical(home.body, home.headers, home.url);
  const sitemapInRobots = /^\s*sitemap\s*:/im.test(robotsTxt);
  const sitemapOk = sitemapInRobots || (!!sitemap && sitemap.status === 200 && /<(urlset|sitemapindex)\b/i.test(sitemap.body));

  const checks: CheckResult[] = [
    { key: "robots", pass: shut.length === 0, value: shut.length ? `${shut.length} blocked: ${shut.map(b => b.name).join(", ")}` : robotsTxt ? "AI search open" : "No robots.txt" },
    { key: "index", pass: noIndex.length === 0, value: noIndex.length ? noIndex.join("; ").slice(0, 160) : "No noindex" },
    { key: "firewall", pass: asGpt?.status === 200, value: asGpt ? String(asGpt.status) : "No answer" },
    { key: "text", pass: words >= MIN_WORDS, value: `${words} words` },
    { key: "llms", pass: isText(llms), value: isText(llms) ? "Found" : llms ? String(llms.status === 200 ? "HTML, not text" : llms.status) : "No answer" },
    { key: "schema", pass: who.length > 0, value: who.length ? who.slice(0, 3).join(", ") : types.length ? `Only ${types.slice(0, 3).join(", ")}` : "None" },
    { key: "card", pass: missing.length === 0, value: missing.length ? `Missing ${missing.join(", ")}` : "Title, description, image" },
    { key: "canonical", pass: !!canon && samePage(canon, home.url), value: !canon ? "Missing" : samePage(canon, home.url) ? "The page itself" : `Points to ${canon.slice(0, 120)}` },
    { key: "sitemap", pass: sitemapOk, value: sitemapInRobots ? "In robots.txt" : sitemapOk ? "/sitemap.xml" : "Not found" },
  ];
  const title = decode(home.body.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  return { domain, url: home.url, measuredAt: (o.now ?? new Date()).toISOString(), title, words, checks, bots };
}

/** An hour's memory of results per domain, and each requester's allowance: 10 checks in 10 minutes. */
export function aiCheckService(o: { read?: Reader; now?: () => number } = {}) {
  const now = o.now ?? Date.now;
  const results = new Map<string, { at: number; out: AiCheck }>();
  const asked = new Map<string, number[]>();
  return {
    /** Null when the requester has used up the allowance. */
    async run(domain: string, requester: string): Promise<AiCheck | null> {
      const t = now();
      const kept = results.get(domain);
      if (kept && t - kept.at < 3_600_000) return kept.out;
      const times = (asked.get(requester) ?? []).filter(x => t - x < 600_000);
      if (times.length >= 10) return null;
      asked.set(requester, [...times, t]);
      if (asked.size > 10_000) asked.clear();
      const out = await aiCheck(domain, { read: o.read, now: new Date(t) });
      if (results.size > 1_000) results.delete(results.keys().next().value!);
      results.set(domain, { at: t, out });
      return out;
    },
  };
}
