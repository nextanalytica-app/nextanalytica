/**
 * Which requests are bots, decided at the edge from what it already has in memory: the user agent (then
 * dropped), the tracker's automation flag (`navigator.webdriver`, W3C WebDriver §4), and Cloudflare's ASN for the
 * request (`request.cf.asn`; the IP itself is never kept). A bot's events are stored with `is_bot = 1`, its name and the
 * reason (`bot_reason`), so every report leaves them out (the rollups filter `is_bot = 0`) and they can still be
 * counted by reason.
 *
 * Sources, and how to refresh them:
 * - Crawlers: curated by hand on 2026-10-23 from the crawler and tool names in monperrus/crawler-user-agents (MIT,
 *   https://github.com/monperrus/crawler-user-agents, `crawler-user-agents.json`: one regex per crawler) and the
 *   vendors' own pages for the AI and search crawlers (OpenAI, Anthropic, Perplexity, Google, Bing, Apple, Meta).
 *   Not a byte copy of that file: the names here are the ones a person can read in a report, and the last pattern is a
 *   catch-all for anything calling itself a bot, crawler or spider.
 * - Datacenters: the autonomous systems the cloud and hosting companies announce their servers from, as registered with
 *   the regional internet registries (look any number up at https://bgp.he.net/AS16509 or PeeringDB). Only networks
 *   that are servers and nothing else (AWS, Azure, Google Cloud, DigitalOcean…). Left out on purpose:
 *   Google's and Microsoft's main networks (people's traffic passes through them too), Cloudflare, Akamai and Fastly
 *   (iCloud Private Relay and WARP exit there), and VPN-heavy hosts (M247, Datacamp), whose visitors are mostly people.
 */
export type BotReason = "crawler" | "automation" | "datacenter" | "no_ua";
export type BotVerdict = { name: string; reason: BotReason } | null;

export type BotOwner = "openai" | "anthropic" | "perplexity" | "google" | "apple" | "meta" | "amazon" | "mistral" | "bytedance" | "common_crawl" | "duckduckgo" | "other";
/** Why an AI bot fetches: a person asked it to just now, to index pages for answers, or to train a model. */
export type BotPurpose = "user_fetch" | "search" | "training";
/** `ai_source`: the assistant the bot serves, as `aiSourceOf` names it, or "" when that function knows none. */
export type AiBot = { name: string; owner: BotOwner; purpose: BotPurpose; ai_source: string };

/**
 * The AI bots whose requests are sent to the crawler door (the same names, in `AI_CRAWLER_UA` in packages/tag, which
 * every sender ships; a test checks the two agree). Each entry was checked on 2026-11-29 against the vendor's own page:
 * - OpenAI: https://developers.openai.com/api/docs/bots (GPTBot trains, OAI-SearchBot is for ChatGPT search, ChatGPT-User is
 *   user-initiated; OAI-AdsBot only checks the landing pages of ads submitted to ChatGPT, so it is a named crawler, not here)
 * - Anthropic: https://support.claude.com/en/articles/8896518 (ClaudeBot trains, Claude-SearchBot is for search, Claude-User is user-initiated)
 * - Perplexity: https://docs.perplexity.ai/guides/bots (PerplexityBot is for search results, Perplexity-User is user-initiated)
 * - Meta: https://developers.facebook.com/docs/sharing/webmasters/web-crawlers (Meta-ExternalAgent trains, Meta-WebIndexer is
 *   for Meta AI search, Meta-ExternalFetcher is user-initiated)
 * - Amazon: https://developer.amazon.com/amazonbot (Amazonbot improves Amazon's products and may train its AI models, so
 *   "training"; Amzn-SearchBot is for search such as Alexa's; Amzn-User fetches live for a person's Alexa question)
 * - Mistral: https://docs.mistral.ai/robots (MistralAI-User is user-initiated, MistralAI-Index is for search, MistralAI-Training trains)
 * - DuckDuckGo: https://duckduckgo.com/duckduckgo-help-pages/results/duckassistbot (fetches live for AI answers, no training)
 * - Common Crawl: https://commoncrawl.org/ccbot (an open crawl repository, used to train models by others: "training")
 * - ByteDance: https://zhanzhang.toutiao.com/docs/intro/26899 (checked 2026-11-30; Bytespider is Toutiao Search's crawler, so
 *   "search"; the page doesn't mention AI, though public crawler lists call it a training crawler)
 * Google-Extended and Applebot-Extended are robots.txt tokens, not user agents (they never fetch), so they are not here.
 */
const AI_BOT_LIST: [string, BotOwner, BotPurpose, string][] = [
  ["GPTBot", "openai", "training", "chatgpt"], ["OAI-SearchBot", "openai", "search", "chatgpt"], ["ChatGPT-User", "openai", "user_fetch", "chatgpt"],
  ["ClaudeBot", "anthropic", "training", "claude"], ["Claude-SearchBot", "anthropic", "search", "claude"], ["Claude-User", "anthropic", "user_fetch", "claude"],
  ["PerplexityBot", "perplexity", "search", "perplexity"], ["Perplexity-User", "perplexity", "user_fetch", "perplexity"],
  ["Meta-ExternalAgent", "meta", "training", ""], ["Meta-WebIndexer", "meta", "search", "meta_ai"], ["Meta-ExternalFetcher", "meta", "user_fetch", "meta_ai"],
  ["Amazonbot", "amazon", "training", ""], ["Amzn-SearchBot", "amazon", "search", ""], ["Amzn-User", "amazon", "user_fetch", ""],
  ["MistralAI-User", "mistral", "user_fetch", "mistral"], ["MistralAI-Index", "mistral", "search", "mistral"], ["MistralAI-Training", "mistral", "training", "mistral"],
  ["Bytespider", "bytedance", "search", ""], ["CCBot", "common_crawl", "training", ""], ["DuckAssistBot", "duckduckgo", "user_fetch", ""],
];
export const AI_BOTS: (AiBot & { re: RegExp })[] = AI_BOT_LIST.map(([name, owner, purpose, ai_source]) => ({ name, owner, purpose, ai_source, re: new RegExp(name, "i") }));

/** The AI bot a user agent names, or null. */
export function aiBotOf(ua: string): AiBot | null {
  const b = AI_BOTS.find(({ re }) => re.test(ua));
  return b ? { name: b.name, owner: b.owner, purpose: b.purpose, ai_source: b.ai_source } : null;
}

/** Known crawlers and tools by user agent, most specific first; the first that matches names it. */
export const CRAWLERS: [RegExp, string][] = [
  // AI crawlers and assistants fetching for a person: the ones in `AI_BOTS`, then the rest.
  ...AI_BOTS.map(({ re, name }): [RegExp, string] => [re, name]),
  [/anthropic-ai/i, "anthropic-ai"], [/Google-Extended/i, "Google-Extended"], [/Applebot/i, "Applebot"], [/FacebookBot/i, "FacebookBot"], [/Diffbot/i, "Diffbot"],
  [/OAI-AdsBot/i, "OAI-AdsBot"], [/cohere-ai/i, "cohere-ai"], [/YouBot/i, "YouBot"], [/PetalBot/i, "PetalBot"], [/Timpibot/i, "Timpibot"], [/ImagesiftBot/i, "ImagesiftBot"], [/omgili/i, "Omgili"], [/AI2Bot/i, "AI2Bot"],
  // Search engines.
  [/Googlebot/i, "Googlebot"], [/Google-InspectionTool/i, "Google-InspectionTool"], [/GoogleOther/i, "GoogleOther"], [/Storebot-Google/i, "Storebot-Google"],
  [/AdsBot-Google/i, "AdsBot-Google"], [/Mediapartners-Google/i, "Mediapartners-Google"], [/APIs-Google/i, "APIs-Google"], [/FeedFetcher-Google/i, "FeedFetcher-Google"],
  [/Google-Read-Aloud/i, "Google-Read-Aloud"], [/bingbot/i, "Bingbot"], [/BingPreview/i, "BingPreview"], [/msnbot/i, "msnbot"], [/adidxbot/i, "adidxbot"],
  [/YandexBot|YandexImages|YandexMetrika|YandexMobileBot|Yandex\w*Bot/i, "YandexBot"], [/DuckDuckBot/i, "DuckDuckBot"], [/Baiduspider/i, "Baiduspider"],
  [/Sogou.*spider/i, "Sogou"], [/Exabot/i, "Exabot"], [/SeznamBot/i, "SeznamBot"], [/Qwant(ify|bot)/i, "Qwant"], [/ia_archiver|archive\.org_bot/i, "Internet Archive"],
  [/Slurp/i, "Yahoo Slurp"], [/MojeekBot/i, "MojeekBot"], [/coccocbot/i, "coccocbot"], [/Yeti\//, "Naver Yeti"], [/Daum(oa)?\//i, "Daum"],
  // SEO and marketing tools.
  [/AhrefsBot|AhrefsSiteAudit/i, "AhrefsBot"], [/SemrushBot|SiteAuditBot/i, "SemrushBot"], [/MJ12bot/i, "MJ12bot"], [/DotBot/i, "DotBot"], [/rogerbot/i, "rogerbot"],
  [/BLEXBot/i, "BLEXBot"], [/DataForSeoBot/i, "DataForSeoBot"], [/SiteCheckerBot/i, "SiteCheckerBotCrawler"], [/serpstatbot/i, "serpstatbot"], [/SEOkicks/i, "SEOkicks"], [/Screaming Frog/i, "Screaming Frog"],
  [/Sitebulb/i, "Sitebulb"], [/barkrowler/i, "Barkrowler"], [/Seekport/i, "Seekport"], [/ZoominfoBot/i, "ZoominfoBot"], [/linkdexbot/i, "linkdexbot"],
  [/MegaIndex/i, "MegaIndex"], [/Mail\.RU_Bot/i, "Mail.RU_Bot"],
  // Link previews.
  [/facebookexternalhit|Facebot/i, "Facebook preview"], [/Twitterbot/i, "Twitterbot"], [/LinkedInBot/i, "LinkedInBot"], [/Slackbot|Slack-ImgProxy/i, "Slackbot"],
  [/Discordbot/i, "Discordbot"], [/TelegramBot/i, "TelegramBot"], [/WhatsApp\//i, "WhatsApp preview"], [/Pinterestbot|Pinterest\/0\./i, "Pinterestbot"],
  [/redditbot/i, "redditbot"], [/Embedly/i, "Embedly"], [/Iframely/i, "Iframely"], [/SkypeUriPreview/i, "Skype preview"], [/vkShare/i, "vkShare"],
  // Monitors and speed tests.
  [/UptimeRobot/i, "UptimeRobot"], [/Pingdom/i, "Pingdom"], [/StatusCake/i, "StatusCake"], [/Site24x7/i, "Site24x7"], [/GTmetrix/i, "GTmetrix"],
  [/Chrome-Lighthouse|Lighthouse/i, "Lighthouse"], [/PageSpeed/i, "PageSpeed Insights"], [/Datadog/i, "Datadog Synthetics"], [/NewRelicPinger/i, "New Relic"],
  [/Uptime-Kuma/i, "Uptime Kuma"], [/Better ?Uptime/i, "Better Uptime"], [/Checkly/i, "Checkly"], [/HetrixTools/i, "HetrixTools"], [/check_http|Nagios/i, "Nagios"],
  [/nextanalytica/i, "nextanalytica"], // our own scanner and preview proxy
  // HTTP libraries and command-line tools.
  [/^curl\//i, "curl"], [/^Wget\//i, "Wget"], [/python-requests/i, "python-requests"], [/python-urllib|Python\/[\d.]+ aiohttp|aiohttp\//i, "Python HTTP"],
  [/python-httpx/i, "python-httpx"], [/Go-http-client/i, "Go HTTP client"], [/^Java\/|Apache-HttpClient|okhttp/i, "Java HTTP client"],
  [/axios\/|node-fetch|undici|^node$/i, "Node HTTP client"], [/libwww-perl|LWP::Simple/i, "Perl LWP"], [/GuzzleHttp|^PHP\//i, "PHP HTTP client"],
  [/Scrapy/i, "Scrapy"], [/HTTrack/i, "HTTrack"], [/colly/i, "Colly"], [/Faraday v|^Ruby$/i, "Ruby HTTP client"], [/PostmanRuntime/i, "Postman"], [/insomnia\//i, "Insomnia"],
];
/** Automation by its user agent: a browser driven by a script. */
export const AUTOMATION_UA: [RegExp, string][] = [
  [/HeadlessChrome/, "Headless Chrome"], [/PhantomJS/i, "PhantomJS"], [/Puppeteer/i, "Puppeteer"], [/Playwright/i, "Playwright"], [/Selenium/i, "Selenium"], [/Cypress\//, "Cypress"],
];
/** Anything else that calls itself a bot, crawler, spider or scraper (not a phone called Cubot). */
const GENERIC = /(?<!cu)bot\b|crawler|spider|scraper/i;

/** Cloud and hosting networks by ASN, with the company: servers, not people's connections. */
export const DATACENTER_ASNS: Record<number, string> = {
  16509: "Amazon AWS", 14618: "Amazon AWS", 396982: "Google Cloud", 14061: "DigitalOcean", 24940: "Hetzner", 213230: "Hetzner", 16276: "OVHcloud",
  63949: "Akamai Linode", 20473: "Vultr", 31898: "Oracle Cloud", 45102: "Alibaba Cloud", 132203: "Tencent Cloud", 51167: "Contabo", 12876: "Scaleway",
  60781: "Leaseweb", 28753: "Leaseweb", 47583: "Hostinger", 8100: "QuadraNet", 36352: "ColoCrossing", 135377: "UCloud", 55990: "Huawei Cloud",
};

/**
 * Whether a batch comes from our React Native SDK: it carries an app (`ap`) and the SDK's own user agent,
 * `nextanalytica-react-native/<sdk version> (<os> <os version>; <device model>)`. Such a batch skips the user-agent rules
 * (a phone's HTTP stack would read as `okhttp` or `CFNetwork`, and the SDK's name as our own scanner) and the browser's
 * fetch-metadata check; the network, the block lists and the shares still apply. Forging it is as easy as forging a browser.
 */
export const fromAppSdk = (b: { c?: { ap?: unknown } }, ua: string | undefined) => !!b.c?.ap && /^nextanalytica-react-native\//.test(ua ?? "");

/** `app`: the batch is the app SDK's (`fromAppSdk`), so the user agent isn't read. */
export function botVerdict(o: { ua: string; webdriver?: boolean; asn?: number; app?: boolean }): BotVerdict {
  if (!o.app) {
    const ua = o.ua.trim();
    if (!ua) return { name: "No user agent", reason: "no_ua" };
    const named = CRAWLERS.find(([re]) => re.test(ua));
    if (named) return { name: named[1], reason: "crawler" };
    const auto = AUTOMATION_UA.find(([re]) => re.test(ua));
    if (auto) return { name: auto[1], reason: "automation" };
    if (GENERIC.test(ua)) return { name: "Other bot", reason: "crawler" };
  }
  if (o.webdriver) return { name: "WebDriver", reason: "automation" };
  const dc = o.asn ? DATACENTER_ASNS[o.asn] : undefined;
  if (dc) return { name: dc, reason: "datacenter" };
  return null;
}
