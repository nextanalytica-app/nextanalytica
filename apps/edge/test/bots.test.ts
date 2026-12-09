import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AI_BOTS, aiBotOf, botVerdict, CRAWLERS, DATACENTER_ASNS } from "../src/bots";
import { aiSourceOf } from "../src/channels";
import { collect, type Row } from "../src/collect";
// By relative path: the tag package's exports map only exposes dist.
import { AI_CRAWLER_UA } from "../../../packages/tag/src/crawlers";

/**
 * Bot filtering at the edge: known crawlers by user agent (the curated list in bots.ts and where it comes
 * from), automation the tracker can see (navigator.webdriver), datacenter networks by the request's ASN, and requests
 * with no user agent. A bot's events keep its verdict and reason with the visit's source, so they are left out of every
 * report but still counted.
 */
const BROWSERS = [
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.6; rv:131.0) Gecko/20100101 Firefox/131.0",
  "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0",
  // In-app browsers are people.
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 339.0.3.12.91",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/470.0.0.37.110]",
  // A phone brand whose name ends in "bot".
  "Mozilla/5.0 (Linux; Android 10; CUBOT X30) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
];

describe("bot filtering at the edge", () => {
  it("lets people's browsers through, in-app browsers included", () => {
    for (const ua of BROWSERS) expect(botVerdict({ ua }), ua).toBeNull();
  });

  it("names known crawlers: search, AI, SEO tools, link previews, monitors and HTTP libraries", () => {
    const cases: [string, string][] = [
      ["Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "Googlebot"],
      ["Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)", "GPTBot"],
      ["Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)", "ClaudeBot"],
      ["Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)", "AhrefsBot"],
      ["SiteCheckerBotCrawler/1.0 (+http://sitechecker.pro)", "SiteCheckerBotCrawler"],
      ["facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)", "Facebook preview"],
      ["Mozilla/5.0 (compatible; UptimeRobot/2.0; http://www.uptimerobot.com/)", "UptimeRobot"],
      ["python-requests/2.32.3", "python-requests"],
      ["curl/8.7.1", "curl"],
      ["Go-http-client/2.0", "Go HTTP client"],
      ["Mozilla/5.0 (compatible; SomethingNewBot/0.1; +https://example.com/bot)", "Other bot"],
    ];
    for (const [ua, name] of cases) expect(botVerdict({ ua }), ua).toEqual({ name, reason: "crawler" });
    expect(CRAWLERS.length).toBeGreaterThan(80);
  });

  it("sees automation: headless browsers by their user agent, WebDriver by the tracker's flag", () => {
    expect(botVerdict({ ua: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/130.0.0.0 Safari/537.36" })).toEqual({ name: "Headless Chrome", reason: "automation" });
    expect(botVerdict({ ua: BROWSERS[1]!, webdriver: true })).toEqual({ name: "WebDriver", reason: "automation" });
  });

  it("flags datacenter networks by ASN (cloud hosting only; VPN and private-relay networks are left alone)", () => {
    expect(botVerdict({ ua: BROWSERS[1]!, asn: 16509 })).toEqual({ name: "Amazon AWS", reason: "datacenter" });
    expect(botVerdict({ ua: BROWSERS[1]!, asn: 24940 })).toEqual({ name: "Hetzner", reason: "datacenter" });
    // Deutsche Telekom (a home network), Cloudflare and Akamai (iCloud Private Relay), M247 (VPNs): people.
    for (const asn of [3320, 13335, 36183, 9009]) expect(botVerdict({ ua: BROWSERS[1]!, asn }), String(asn)).toBeNull();
    expect(Object.keys(DATACENTER_ASNS).length).toBeGreaterThan(10);
  });

  it("a request with no user agent is a bot", () => {
    expect(botVerdict({ ua: "" })).toEqual({ name: "No user agent", reason: "no_ua" });
  });

  it("a bot's events keep the verdict beside the visit's source, campaign and ad click kind", async () => {
    const got: Row[] = [];
    const batch = { k: "sk_northwind", c: { ss: 1_700_000_000_000, sr: "https://www.google.com/", su: { s: "google", m: "cpc", c: "brand" }, ck: "gclid", cs: "none" as const, au: 1 as const },
      e: [{ t: "pageview", ts: 1_700_000_000_100, sid: "s-1", vid: "s-1", p: "/", pv: "pv-1", sq: 1 }] };
    const r = await collect(new Request("https://t.nextanalytica.app/e", { method: "POST", body: JSON.stringify(batch), headers: { origin: "https://northwind.io" } }), {
      lookup: async () => ({ projectId: "northwind", domain: "northwind.io" }), sink: async (rs) => void got.push(...rs), now: 1_700_000_000_500,
      ua: BROWSERS[1]!, asn: 3320,
    });
    expect(r.status).toBe(204);
    expect(got[0]).toMatchObject({ is_bot: 1, bot_name: "WebDriver", channel: "Paid search", utm_source: "google", utm_medium: "cpc", utm_campaign: "brand", click_id_kind: "gclid", device: "desktop" });
    const people: Row[] = [];
    await collect(new Request("https://t.nextanalytica.app/e", { method: "POST", body: JSON.stringify({ ...batch, c: { ...batch.c, au: undefined } }), headers: { origin: "https://northwind.io", "sec-fetch-mode": "cors" } }), {
      lookup: async () => ({ projectId: "northwind", domain: "northwind.io" }), sink: async (rs) => void people.push(...rs), now: 1_700_000_000_500, ua: BROWSERS[1]!, asn: 3320,
    });
    // A real browser sends Fetch Metadata; without it the batch is implausible, a bot for another reason.
    expect(people[0]).toMatchObject({ is_bot: 0 });
    expect(people[0]!.bot_name).toBeUndefined();
    const forged: Row[] = [];
    await collect(new Request("https://t.nextanalytica.app/e", { method: "POST", body: JSON.stringify({ ...batch, c: { ...batch.c, au: undefined } }), headers: { origin: "https://northwind.io" } }), {
      lookup: async () => ({ projectId: "northwind", domain: "northwind.io" }), sink: async (rs) => void forged.push(...rs), now: 1_700_000_000_500, ua: BROWSERS[1]!, asn: 3320,
    });
    // A bot by none of bots.ts's reasons but implausible: flagged, with its own reason, so never a crawler.
    expect(forged[0]).toMatchObject({ is_bot: 1, bot_name: "Implausible: no fetch metadata" });
  });
});

describe("AI bots", () => {
  const ua = (name: string) => `Mozilla/5.0 AppleWebKit/537.36; compatible; ${name}/1.0; +https://example.com/bot`;
  it("names the bot with its owner, purpose and assistant", () => {
    expect(aiBotOf("Mozilla/5.0 AppleWebKit/537.36; compatible; ChatGPT-User/1.0; +https://openai.com/bot")).toEqual({ name: "ChatGPT-User", owner: "openai", purpose: "user_fetch", ai_source: "chatgpt" });
    const cases: [string, string, string][] = [
      ["OAI-SearchBot", "search", "chatgpt"], ["GPTBot", "training", "chatgpt"], ["Claude-User", "user_fetch", "claude"], ["ClaudeBot", "training", "claude"],
      ["Claude-SearchBot", "search", "claude"], ["Perplexity-User", "user_fetch", "perplexity"], ["PerplexityBot", "search", "perplexity"], ["MistralAI-User", "user_fetch", "mistral"],
      ["Bytespider", "search", ""], ["CCBot", "training", ""], ["Amazonbot", "training", ""], ["Meta-ExternalAgent", "training", ""], ["Meta-ExternalFetcher", "user_fetch", "meta_ai"], ["DuckAssistBot", "user_fetch", ""],
      ["Meta-WebIndexer", "search", "meta_ai"], ["Amzn-SearchBot", "search", ""], ["Amzn-User", "user_fetch", ""], ["MistralAI-Index", "search", "mistral"], ["MistralAI-Training", "training", "mistral"],
    ];
    for (const [name, purpose, ai_source] of cases) expect(aiBotOf(ua(name)), name).toMatchObject({ name, purpose, ai_source });
    expect(aiBotOf("meta-webindexer/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/web-crawlers)")).toMatchObject({ name: "Meta-WebIndexer", owner: "meta" });
  });
  it("names OAI-AdsBot as a crawler but sends it nowhere: it checks ad landing pages, not content", () => {
    const u = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-AdsBot/1.0; +https://openai.com/adsbot";
    expect(aiBotOf(u)).toBeNull(); expect(AI_CRAWLER_UA.test(u)).toBe(false);
    expect(botVerdict({ ua: u })).toEqual({ name: "OAI-AdsBot", reason: "crawler" });
  });
  it("leaves out people's browsers, search crawlers and robots.txt tokens", () => {
    for (const u of [...BROWSERS, "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "Applebot/0.1", "Mozilla/5.0 (Macintosh) Applebot-Extended/1.0"]) expect(aiBotOf(u), u).toBeNull();
  });
  it("every assistant is one aiSourceOf knows", () => {
    for (const b of AI_BOTS) if (b.ai_source) expect(aiSourceOf(b.ai_source), b.name).toBe(b.ai_source);
  });
  it("the list and the senders' regex agree, both ways", () => {
    expect([...AI_CRAWLER_UA.source.split("|")].sort()).toEqual(AI_BOTS.map((b) => b.name).sort());
    for (const b of AI_BOTS) expect(AI_CRAWLER_UA.test(ua(b.name)), b.name).toBe(true);
    for (const u of [...BROWSERS, ua("Googlebot"), "Applebot/0.1", "Mozilla/5.0 (Macintosh) Applebot-Extended/1.0"]) expect(AI_CRAWLER_UA.test(u), u).toBe(false);
  });
  it("the WordPress plugin ships the same pattern", () => {
    const php = readFileSync(fileURLToPath(new URL("../../../integrations/wordpress/nextanalytica/includes/core.php", import.meta.url).href), "utf8");
    const m = /function nextanalytica_is_ai_crawler[\s\S]*?preg_match\('\/(.+)\/i', \$ua\)/.exec(php);
    expect(m?.[1]).toBe(AI_CRAWLER_UA.source);
  });
  it("botVerdict still names them as crawlers", () => {
    for (const b of AI_BOTS) expect(botVerdict({ ua: ua(b.name) }), b.name).toEqual({ name: b.name, reason: "crawler" });
  });
});
