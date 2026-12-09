import type { BotOwner } from "./bots";

/** `verified`: the IP is in the owner's published ranges; `unverified`: it is not (a spoofed user agent); `unknown`: no list, or no usable IP. */
export type Verified = "verified" | "unverified" | "unknown";

/**
 * The lists of addresses AI bot owners publish for their crawlers, all `{ prefixes: [{ ipv4Prefix } | { ipv6Prefix }] }`
 * except Amazon's (see `rangesOf`). Each address was fetched and its shape checked on 2026-11-29. An owner's lists are
 * read as one: a hit naming any of its bots is verified against all of them.
 * - OpenAI: https://developers.openai.com/api/docs/bots
 * - Anthropic: https://support.claude.com/en/articles/8896518 (one list for "Anthropic Bots", without saying which;
 *   ClaudeBot, Claude-SearchBot and Claude-User are checked against it)
 * - Perplexity: https://docs.perplexity.ai/guides/bots
 * - Amazon: https://developer.amazon.com/amazonbot (one page each for Amazonbot, Amzn-SearchBot and Amzn-User: an HTML
 *   page with the JSON in its only code block)
 * - Mistral: https://docs.mistral.ai/robots (MistralAI-User and MistralAI-Index; MistralAI-Training has none, see `NO_LIST`)
 * - DuckDuckGo: https://duckduckgo.com/duckduckgo-help-pages/results/duckassistbot
 * - Common Crawl: https://commoncrawl.org/ccbot
 * Checked and left out: Meta (no list for any of its crawlers), Apple (https://search.developer.apple.com/applebot.json
 * fits, but Applebot is a search crawler that isn't in `AI_BOTS`, so no hit would read it). ByteDance: see `FIXED_RANGES`.
 */
export const RANGE_URLS: Partial<Record<BotOwner, string[]>> = {
  openai: ["https://openai.com/gptbot.json", "https://openai.com/searchbot.json", "https://openai.com/chatgpt-user.json"],
  anthropic: ["https://claude.com/crawling/bots.json"],
  perplexity: ["https://www.perplexity.ai/perplexitybot.json", "https://www.perplexity.ai/perplexity-user.json"],
  amazon: ["https://developer.amazon.com/amazonbot/ip-addresses/", "https://developer.amazon.com/amazonbot/searchbot-ip-addresses/", "https://developer.amazon.com/amazonbot/live-ip-addresses/"],
  mistral: ["https://mistral.ai/mistralai-user-ips.json", "https://mistral.ai/mistralai-index-ips.json"],
  duckduckgo: ["https://duckduckgo.com/duckassistbot.json"],
  common_crawl: ["https://index.commoncrawl.org/ccbot.json"],
};

/**
 * Ranges an owner publishes only on a page with no list to fetch, copied by hand. They may not be all of them: the owner's
 * own test is reverse DNS, which the edge doesn't do. So an address inside them is "verified", and one outside is
 * "unknown", never "unverified".
 * - ByteDance: https://zhanzhang.toutiao.com/docs/intro/26899, checked 2026-11-30 (Bytespider; reverse DNS to `.bytedance.com`)
 */
export const FIXED_RANGES: Partial<Record<BotOwner, string[]>> = {
  bytedance: ["110.249.201.0/24", "110.249.202.0/24", "111.225.148.0/24", "111.225.149.0/24", "220.243.135.0/24", "220.243.136.0/24", "220.243.188.0/24", "220.243.189.0/24", "60.8.123.0/24", "60.8.151.0/24"],
};

/** Bots whose owner publishes lists, but none for them: checking them against the others would call them spoofed. */
export const NO_LIST = new Set(["MistralAI-Training"]);

const MAX_AGE = 24 * 3600_000;

/** An IPv4 address as a 32-bit number, or null. */
function v4(s: string): number | null {
  const p = s.split(".");
  if (p.length !== 4 || !p.every((x) => /^\d{1,3}$/.test(x) && +x < 256)) return null;
  return p.reduce((n, x) => n * 256 + +x, 0);
}
/** An IPv6 address as eight 16-bit groups, or null. An embedded IPv4 tail (`::ffff:1.2.3.4`) counts for two groups. */
function v6(s: string): number[] | null {
  if (!s.includes(":") || (s.match(/::/g) ?? []).length > 1) return null;
  const tail = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (tail) { const n = v4(tail[1]); if (n === null) return null; s = s.slice(0, -tail[1].length) + (n >>> 16).toString(16) + ":" + (n & 0xffff).toString(16); }
  const [head, rest] = s.split("::");
  const a = head ? head.split(":") : [], b = rest ? rest.split(":") : [];
  const fill = 8 - a.length - b.length;
  if (rest === undefined ? a.length !== 8 : fill < 1) return null;
  const g = [...a, ...Array(rest === undefined ? 0 : fill).fill("0"), ...b];
  return g.every((x) => /^[0-9a-f]{1,4}$/i.test(x)) ? g.map((x) => parseInt(x, 16)) : null;
}
/** A CIDR as address and prefix length, or null. */
function cidr(s: string): { a: number | number[]; len: number } | null {
  const [ip, l, ...x] = s.split("/");
  if (l === undefined || x.length || !/^\d{1,3}$/.test(l)) return null;
  const len = +l, a4 = v4(ip);
  if (a4 !== null) return len <= 32 ? { a: a4, len } : null;
  const a6 = v6(ip);
  return a6 && len <= 128 ? { a: a6, len } : null;
}

/**
 * The CIDRs in a published list; entries that aren't a valid IPv4 or IPv6 prefix are skipped. Besides `ipv4Prefix` and
 * `ipv6Prefix`, takes Amazon's `ip_prefix`, and a bare address (as Amazon's Amazonbot list gives them) as a /32 or /128.
 */
export function parseRanges(json: unknown): string[] {
  const list = (json as { prefixes?: unknown } | null)?.prefixes;
  if (!Array.isArray(list)) return [];
  return list.flatMap((e: { ipv4Prefix?: unknown; ipv6Prefix?: unknown; ip_prefix?: unknown } | null) => {
    const c = e?.ipv4Prefix ?? e?.ipv6Prefix ?? e?.ip_prefix;
    if (typeof c !== "string") return [];
    if (cidr(c)) return [c];
    return v4(c) !== null ? [`${c}/32`] : v6(c) ? [`${c}/128`] : [];
  });
}

/** The CIDRs in a response body: the JSON itself, or the JSON in an HTML page's first `<pre><code>` block (Amazon's). */
export function rangesOf(body: string): string[] {
  try { return parseRanges(JSON.parse(body)); } catch { /* not JSON: an HTML page */ }
  const code = /<pre[^>]*>\s*<code[^>]*>([\s\S]*?)<\/code>/i.exec(body)?.[1];
  if (!code) return [];
  try { return parseRanges(JSON.parse(code.replace(/&quot;/g, '"').replace(/&amp;/g, "&"))); } catch { return []; }
}

/** An IPv4-mapped IPv6 address (`::ffff:1.2.3.4`, as a dual-stack server reports an IPv4 client) as its IPv4 address. */
const unmapped = (ip: string) => /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1] ?? ip;

/** Whether `ip` is inside any of the CIDRs (an IPv4 address only matches IPv4 prefixes, and the same for IPv6). */
export function inRanges(ip: string, cidrs: string[]): boolean {
  ip = unmapped(ip);
  const a4 = v4(ip), a6 = a4 === null ? v6(ip) : null;
  if (a4 === null && !a6) return false;
  return cidrs.some((s) => {
    const c = cidr(s);
    if (!c) return false;
    if (a4 !== null) return typeof c.a === "number" && (c.len === 0 || a4 >>> (32 - c.len) === c.a >>> (32 - c.len));
    if (typeof c.a === "number") return false;
    for (let i = 0, left = c.len; left > 0; i++, left -= 16) {
      const sh = 16 - Math.min(16, left);
      if (a6![i] >>> sh !== c.a[i] >>> sh) return false;
    }
    return true;
  });
}

/**
 * The owner's CIDRs from KV `ranges:<owner>` (`{ at, cidrs }`), refreshed lazily once a copy is older than 24 hours:
 * in `wait` (the request's `waitUntil`) when a copy exists to serve meanwhile, inline when there is none. Each fetch
 * gives up after 5 seconds. A refresh writes back the CIDRs of every URL that fetched and parsed; only when none did
 * does the old copy stay. `null`: the owner publishes no list, or there is no copy and every fetch failed.
 */
export function rangeStore(kv: KVNamespace, f: typeof fetch = fetch, now: () => number = Date.now, wait: (p: Promise<unknown>) => void = () => {}): (owner: BotOwner) => Promise<string[] | null> {
  return async (owner) => {
    const urls = RANGE_URLS[owner];
    if (!urls) return null;
    const key = `ranges:${owner}`;
    const copy = await kv.get<{ at: number; cidrs: string[] }>(key, "json");
    if (copy && now() - copy.at < MAX_AGE) return copy.cidrs;
    const refresh = async () => {
      const lists = await Promise.all(urls.map(async (u) => {
        try { const r = await f(u, { signal: AbortSignal.timeout(5000) }); return r.ok ? rangesOf(await r.text()) : []; } catch { return []; }
      }));
      const cidrs = lists.flat();
      if (!cidrs.length) return null;
      try { await kv.put(key, JSON.stringify({ at: now(), cidrs })); } catch { /* served from memory this time; the next request retries */ }
      return cidrs;
    };
    if (copy) { wait(refresh()); return copy.cidrs; }
    return refresh();
  };
}

/** Whether a request from `ip` that names `bot` really comes from its owner's published ranges. */
export async function verify(bot: { name: string; owner: BotOwner }, ip: string | undefined, ranges: (o: BotOwner) => Promise<string[] | null>): Promise<Verified> {
  if (ip) ip = unmapped(ip);
  if (!ip || (v4(ip) === null && !v6(ip)) || NO_LIST.has(bot.name)) return "unknown";
  const fixed = FIXED_RANGES[bot.owner];
  if (fixed) return inRanges(ip, fixed) ? "verified" : "unknown";
  const cidrs = await ranges(bot.owner);
  if (!cidrs) return "unknown";
  return inRanges(ip, cidrs) ? "verified" : "unverified";
}
