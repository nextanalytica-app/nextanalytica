/**
 * Other analytics tools, one record each: the facts every comparison, alternatives page and "best analytics for…"
 * page is written from. Each record says where its facts come from and when they were checked; a field we couldn't
 * confirm on the tool's own pages is left out, and pages leave it out too.
 * Change a fact here and every generated page that uses it changes with it.
 */
import { NEWEST, pathOf, type DocPage } from "../content.ts";

export interface Tool {
  id: string;
  name: string;
  /** Web analytics for a site, or product analytics for an app's events. */
  kind: "web" | "product";
  /** One line: what it is, in plain words. */
  what: string;
  /** Who it fits best, as a table cell. */
  bestFor: string;
  cookies?: string;
  selfHost?: string;
  /** How an agent reaches it over MCP, or that none was found on its site. */
  mcp?: string;
  /** Checks or reports that run without anyone asking. */
  schedule?: string;
  /** Where its cloud keeps data, when its own pages say. */
  dataIn?: string;
  /** Open source, with its license, when its own pages say. */
  license?: string;
  /** Why people look elsewhere: honest limits, from its own pages. */
  limits?: string[];
  /** When it's the better choice: for a generated "nextanalytica vs" page. */
  strengths?: string;
  /** Live or real-time views, when its own pages say. */
  realtime?: string;
  /** What its own pages show it does, as tags the "best for" pages filter on: revenue, funnels, replay, ai-traffic, agent-first, simple. */
  tags?: string[];
  /** Our one-to-one page, when there is one. */
  compare?: string;
  sources: string[];
  checked: string;
}

/** nextanalytica, in the same shape, from our own code and docs. */
export const US: Tool = {
  id: "nextanalytica", name: "nextanalytica", kind: "web", what: "web analytics your agent reads over MCP, with skills that check the numbers on a schedule",
  bestFor: "Teams that work with an agent", cookies: "None until a visitor agrees", selfHost: "No", mcp: "Its own, the main way in",
  schedule: "Skills your agent runs, and daily rules", dataIn: "The EU (Nuremberg)", realtime: "Visitors and page views in the last five minutes", sources: ["/docs"], checked: "2026-11-29",
};

export const TOOLS: Tool[] = [
  { id: "google-analytics", kind: "web", name: "Google Analytics 4", what: "Google's free analytics for marketing, tied into Google Ads", bestFor: "Marketing tied to Google Ads",
    cookies: "The `_ga` cookie; consent needed in the EU", selfHost: "No", mcp: "Google's open-source server, run or hosted by you", schedule: "Automated insights and scheduled emails",
    compare: "/docs/compare/google-analytics", sources: ["https://developers.google.com/analytics/devguides/MCP", "https://support.google.com/analytics/answer/12195621"], checked: "2026-11-29" },
  { id: "posthog", kind: "product", name: "PostHog", what: "a product platform: analytics, session replay, feature flags, experiments, surveys and error tracking", bestFor: "Product teams",
    cookies: "A cookie by default; cookieless is a setting", selfHost: "A hobby setup, not supported", mcp: "Its own, reads and writes", schedule: "Alerts and subscriptions",
    compare: "/docs/compare/posthog", sources: ["https://posthog.com/docs/model-context-protocol"], checked: "2026-11-29" },
  { id: "plausible", kind: "web", name: "Plausible", what: "simple, privacy-friendly analytics: one clean dashboard and no cookies", bestFor: "A simple dashboard for people",
    cookies: "None", selfHost: "Community Edition", mcp: "Its own, read-only, two tools", schedule: "Weekly or monthly email reports, traffic spike alerts",
    limits: ["It's one dashboard for people: your agent's MCP access is read-only, with two tools.", "It reads your site's own data, not Search Console or ad platforms next to it.", "Nothing explains a change for you; reports are emailed numbers."],
    compare: "/docs/compare/plausible", sources: ["https://plausible.io/docs/mcp", "https://plausible.io/self-hosted-web-analytics"], checked: "2026-11-29" },
  { id: "umami", kind: "web", name: "Umami", what: "open-source web and product analytics with a dashboard for events, funnels, retention, replay and heatmaps", bestFor: "Open source with a full dashboard",
    cookies: "None", selfHost: "Yes", license: "MIT", mcp: "Its own, read-only, API key", schedule: "Emailed summaries on Umami Cloud",
    limits: ["It's built around a dashboard; its MCP server reads with an API key rather than each person signing in.", "Hosting it yourself means running and updating it yourself.", "Checks on a schedule are emailed summaries, on Cloud only."],
    compare: "/docs/compare/umami", sources: ["https://docs.umami.is/docs/mcp", "https://umami.is"], checked: "2026-11-29" },
  { id: "fathom", kind: "web", name: "Fathom", what: "a hosted, privacy-first alternative to Google Analytics that never sets a cookie", bestFor: "A simple hosted dashboard",
    cookies: "None", selfHost: "No", mcp: "Not found on its site", schedule: "Weekly or monthly email reports", dataIn: "EU visitors' personal data in the EU; anonymized analytics in the US",
    limits: ["We found no MCP server on its site: your agent can't read it directly.", "It's hosted only; you can't run it yourself.", "Reports are emailed numbers, not explanations."],
    compare: "/docs/compare/fathom", sources: ["https://usefathom.com/features", "https://usefathom.com/features/data-isolation"], checked: "2026-11-29" },
  { id: "matomo", kind: "web", name: "Matomo", what: "a full analytics suite you can host yourself, or use as Matomo Cloud", bestFor: "A full suite you own",
    cookies: "Configurable; can run without consent", selfHost: "Yes", license: "GPL v3 core; premium plugins closed source", mcp: "Not found on its site", dataIn: "Matomo Cloud: Frankfurt",
    limits: ["It's a large suite of reports to learn.", "We found no MCP server on its site: your agent can't read it directly.", "Heatmaps and session recordings are an add-on when you host it."],
    compare: "/docs/compare/matomo", sources: ["https://matomo.org/product-features/", "https://matomo.org/free-software/"], checked: "2026-11-29" },
  { id: "simple-analytics", kind: "web", name: "Simple Analytics", what: "a privacy-friendly, simple alternative to Google Analytics with no cookies", bestFor: "A simple dashboard, managed by your agent too",
    cookies: "None", mcp: "Its own, reads and writes, 53 tools", schedule: "Scheduled weekly or monthly email reports",
    limits: ["Its MCP server is a way into the dashboard's data and settings, not a reader of your other sources.", "Checks on a schedule are emailed reports."],
    compare: "/docs/compare/simple-analytics", sources: ["https://docs.simpleanalytics.com/mcp"], checked: "2026-11-29" },
  { id: "mixpanel", kind: "product", strengths: "When your product team tracks events across an app and wants session replay, experiments and feature flags next to them.", name: "Mixpanel", what: "a product analytics platform, with session replay, experiments and feature flags", bestFor: "Product teams tracking events",
    mcp: "Its own, hosted in the US, EU and India, reads and writes",
    limits: ["It's product analytics: more than a website needs, built around tracked events.", "Session replay, experiments and flags are part of the package whether you need them or not."],
    sources: ["https://docs.mixpanel.com/docs/mcp", "https://mixpanel.com"], checked: "2026-11-29" },
  { id: "amplitude", kind: "product", strengths: "When your product team tracks events across an app and wants replay, experiments, surveys and monitors in one place.", name: "Amplitude", what: "a product analytics platform, with session replay, experiments, surveys and feature management", bestFor: "Product teams tracking events",
    mcp: "Its own, hosted in the US and EU, reads and writes", schedule: "Chart monitors and alerts",
    limits: ["It's product analytics: more than a website needs, built around tracked events.", "Replay, experiments and surveys come with it whether you need them or not."],
    sources: ["https://amplitude.com/docs/amplitude-ai/amplitude-mcp", "https://amplitude.com"], checked: "2026-11-29" },
  { id: "pirsch", kind: "web", name: "Pirsch", what: "privacy-friendly web analytics made and hosted in Germany, with an open-source core", bestFor: "A cookie-free dashboard hosted in Germany",
    cookies: "None", mcp: "A community server, local and read-only, three tools", schedule: "Email reports, traffic alerts and spike notifications", dataIn: "Germany",
    strengths: "When you want a simple, cookie-free dashboard hosted in Germany, with funnels, email reports, traffic alerts and webhooks.",
    limits: ["Its MCP server is a community integration, not an official one: local, read-only, with three tools.", "Its reports are emailed numbers; nothing explains a change for you."],
    sources: ["https://pirsch.io", "https://docs.pirsch.io/integrations/mcp"], checked: "2026-11-29" },
  { id: "swetrix", kind: "web", name: "Swetrix", what: "a privacy-first, open-source Google Analytics alternative, with performance monitoring and error tracking", bestFor: "Open source with errors and alerts",
    cookies: "None", selfHost: "Community Edition", mcp: "Its own, local or self-started over HTTP, API key, read-only by default", schedule: "Email reports; alerts to email, Slack, Telegram, Discord or webhooks", dataIn: "The EU",
    strengths: "When you want open-source analytics you can host yourself, with error tracking, session replay and alerts to Slack, Telegram or Discord.",
    limits: ["Its MCP server signs in with an API key and runs locally, or on a server you start yourself.", "Writes through MCP stay off until you turn them on."],
    sources: ["https://swetrix.com", "https://swetrix.com/docs/mcp"], checked: "2026-11-29" },
  { id: "goatcounter", kind: "web", name: "GoatCounter", what: "simple, open-source web analytics with no tracking of personal data", bestFor: "A personal or small site",
    cookies: "None", selfHost: "Yes", mcp: "Not found on its site",
    strengths: "When you run a personal or small site and want simple, open-source analytics, hosted or on your own server, with a JSON API.",
    limits: ["We found no MCP server on its site: your agent can't read it directly.", "Funnels and revenue aren't stated on its site."],
    sources: ["https://www.goatcounter.com", "https://www.goatcounter.com/help"], checked: "2026-11-29" },
  { id: "rybbit", kind: "web", name: "Rybbit", what: "an open-source, cookieless web and product analytics platform", bestFor: "Open source with replay and funnels",
    cookies: "None", selfHost: "Yes", license: "AGPL-3.0", mcp: "Its own, hosted, API key or OAuth, reads and writes", dataIn: "EU cloud, or your own servers",
    strengths: "When you want open-source web and product analytics with session replay, funnels, journeys and retention, in its EU cloud or on your own servers.",
    limits: ["Its MCP server includes destructive tools, such as deleting a site: scope the key you give your agent.", "It's a dashboard first; nothing runs on a schedule that its pages describe."],
    sources: ["https://rybbit.com", "https://rybbit.com/docs/mcp", "https://github.com/rybbit-io/rybbit"], checked: "2026-11-29" },
  { id: "clicky", kind: "web", name: "Clicky", what: "agent-ready, privacy-friendly, real-time analytics used by more than a million websites", bestFor: "Real-time visitor detail",
    cookies: "No tracking cookies by default", mcp: "Its own, remote, read-only, user key", schedule: "Uptime alerts", realtime: "Real-time visitors and actions",
    strengths: "When you want real-time visitor detail, heatmaps and uptime alerts, with a read-only MCP server.",
    limits: ["Its MCP server is read-only and signs in with a user key in a header or the address.", "Funnels and revenue aren't stated on its site."],
    sources: ["https://clicky.com", "https://clicky.com/mcp"], checked: "2026-11-29" },
  { id: "statcounter", kind: "web", name: "StatCounter", what: "simple web analytics with a live feed of your visitors", bestFor: "A live visitor feed",
    mcp: "Not found on its site", schedule: "Daily, weekly or monthly email reports; returning-visitor alerts", realtime: "A live feed of visitors",
    strengths: "When you want a long-standing, simple counter with a live visitor feed, heatmaps, session replay and email reports.",
    limits: ["We found no MCP server on its site: your agent can't read it directly.", "Custom events and funnels aren't stated on its site."],
    sources: ["https://statcounter.com", "https://statcounter.com/features/"], checked: "2026-11-29" },
  { id: "piwik-pro", kind: "web", name: "Piwik PRO", what: "analytics, consent management and data activation in one suite, built for European privacy standards", bestFor: "Enterprises with strict privacy rules",
    mcp: "Its own, local, API credentials, read-only by default", schedule: "Scheduled reports and alerts on its enterprise tiers", dataIn: "Sweden; enterprise can choose Germany, the Netherlands, Sweden and others",
    strengths: "When you need consent management and analytics in one enterprise suite, with a choice of data centers and unsampled data.",
    limits: ["Its MCP server runs locally, with API credentials from your account.", "Scheduled reports and alerts come only with its enterprise tiers."],
    sources: ["https://piwik.pro/core-vs-enterprise/", "https://developers.piwik.pro/docs/mcp-server.md"], checked: "2026-11-29" },
  { id: "heap", kind: "product", name: "Heap", what: "product analytics, now part of Contentsquare, with session replay and an AI assistant, Sense Chat", bestFor: "Product teams studying behavior",
    mcp: "Not found on its pages",
    strengths: "When your product team wants product analytics with session replay and an AI assistant inside the product.",
    limits: ["We found no MCP server on its pages: your agent can't read it directly.", "It's product analytics, built around a product team's questions rather than a website's."],
    sources: ["https://heap.io", "https://www.heap.io/platform/artificial-intelligence"], checked: "2026-11-29" },
  { id: "lodd", kind: "web", name: "Lodd", what: "a web analytics MCP server for AI agents, with no cookies", bestFor: "Developers who want a local MCP server",
    cookies: "None", mcp: "Its own, local or remote, email code, 46 tools", realtime: "Active visitors in the last five minutes",
    limits: ["Checks on a schedule rely on your agent running them; none are built in.", "It calls itself read-only, but its tools create sites, keys and links."],
    compare: "/docs/compare/lodd", sources: ["https://lodd.dev/docs", "https://lodd.dev/llms.txt"], checked: "2026-11-29" },
  { id: "mcp-analytics", kind: "web", name: "mcp-analytics", what: "web analytics with no dashboard, queried through Claude or any MCP client", bestFor: "Side projects read through an agent",
    cookies: "None by default", mcp: "Its own, remote, OAuth, 26 tools", dataIn: "Germany",
    limits: ["A conversion is one event: there are no multi-step funnels.", "Its pages describe no checks on a schedule."],
    compare: "/docs/compare/mcp-analytics", sources: ["https://mcp-analytics.com/docs", "https://mcp-analytics.com/mcp/tools"], checked: "2026-11-29" },
  { id: "clerion", kind: "web", name: "Clerion", what: "website intelligence for AI founders, read through MCP", bestFor: "AI founders who want answers through MCP",
    cookies: "None", selfHost: "No", mcp: "Its own, remote, OAuth or a key, 28 tools, mostly reads",
    strengths: "When you're an AI founder who wants your site's numbers, AI referrals and errors through MCP, hosted and cookie-free.",
    limits: ["It's hosted only.", "Its pages describe no checks on a schedule."],
    sources: ["https://getclerion.com/docs/mcp"], checked: "2026-11-29" },
  { id: "datafast", kind: "web", name: "DataFast", what: "revenue-first web analytics for founders: which channels bring visitors, sign-ups and payments, with payment providers connected", bestFor: "Founders tying revenue to channels",
    cookies: "A cookie by default; a cookieless script is an option", mcp: "Its own, remote, OAuth or an API token, 63 tools, reads and writes", schedule: "Email alerts when a goal is completed", realtime: "Active visitors in the last 10 minutes, on a map",
    strengths: "When revenue attribution is the point: you connect Stripe, LemonSqueezy, Paddle or another payment provider and want MRR, LTV and churn by channel in a dashboard, with an MCP server and a CLI next to it.",
    limits: ["Its default script uses a cookie, so you may need a cookie banner; the cookieless script is a separate setting.", "It's a dashboard first: its alerts are emails when a goal is completed, not checks that explain a change."],
    sources: ["https://datafa.st/llms.txt", "https://datafa.st/docs/mcp-tools", "https://datafa.st/docs/gdpr-cookieless-tracking"], checked: "2026-11-30" },
  { id: "databuddy", kind: "product", name: "Databuddy", what: "cookieless product analytics for founders without a data team", bestFor: "Founders without a data team",
    cookies: "None", mcp: "Its own, remote, browser sign-in, 58 tools, asks before changes", schedule: "Daily or weekly checks posted to Slack, on some plans",
    strengths: "When you want product analytics with an MCP server that previews every change before it writes, and checks that post to Slack.",
    limits: ["It's product analytics: more than a website needs.", "Its checks on a schedule come on some plans only."],
    sources: ["https://databuddy.cc", "https://databuddy.cc/mcp"], checked: "2026-11-29" },
];

/** Tags, each from the tool's own pages (see its sources) or our compare pages, checked 2026-11-29. */
const TAGS: Record<string, string[]> = {
  nextanalytica: ["revenue", "funnels", "ai-traffic", "agent-first"],
  "google-analytics": ["ai-traffic"], posthog: ["replay", "experiments"], mixpanel: ["replay", "experiments"], amplitude: ["replay", "experiments"], heap: ["replay"],
  plausible: ["revenue", "funnels", "simple"], umami: ["revenue", "funnels", "replay"], fathom: ["simple"], "simple-analytics": ["simple"],
  matomo: ["funnels", "replay", "ai-traffic"], pirsch: ["funnels", "revenue", "simple"], swetrix: ["funnels", "revenue", "replay"],
  goatcounter: ["simple"], rybbit: ["funnels", "replay"], clicky: ["agent-first", "simple"], statcounter: ["replay", "simple"],
  lodd: ["agent-first", "funnels", "revenue"], datafast: ["revenue", "funnels"], "mcp-analytics": ["agent-first"], clerion: ["agent-first", "ai-traffic"],
};
for (const tool of [US, ...TOOLS]) tool.tags = TAGS[tool.id] ?? [];
const has = (t: Tool, tag: string) => !!t.tags?.includes(tag);
const ownMcp = (t: Tool) => !!t.mcp?.startsWith("Its own");

const byId = (id: string) => TOOLS.find(t => t.id === id)!;
/** "November 29, 2026", or "November 29 and 30, 2026": the days the listed tools' facts were checked. */
const checkedOn = (tools: Tool[]) => {
  const days = [...new Set((tools.length ? tools : [US]).map(t => t.checked))].sort();
  const long = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  if (days.length === 1) return long(days[0]!);
  const same = days.every(d => d.slice(0, 7) === days[0]!.slice(0, 7));
  const join = days.length === 2 ? "and" : "to";
  return same ? `${long(days[0]!).replace(/,.*/, "")} ${join} ${Number(days.at(-1)!.slice(8))}, ${days[0]!.slice(0, 4)}` : `${long(days[0]!)} ${join} ${long(days.at(-1)!)}`;
};
export const alternativesSlug = (t: Tool) => `compare/${t.id}-alternatives`;
/** Tools that get a generated alternatives page: the ones with written limits and no hand-written page. */
export const alternativesFor = () => TOOLS.filter(t => t.limits?.length);

const cell = (v?: string) => v ?? "Not stated on its pages";
/** Our one-to-one page for a tool: hand-written, or generated from its record. */
export const cmpUrl = (t: Tool) => t.compare ?? (t.strengths ? `/docs/compare/${t.id}` : undefined);
const row = (t: Tool) => `| ${cmpUrl(t) ? `[${t.name}](${cmpUrl(t)})` : t.name} | ${t.bestFor} | ${cell(t.cookies)} | ${cell(t.selfHost)} | ${cell(t.mcp)} |`;
const page = (slug: string, title: string, description: string, body: string, seoTitle: string): DocPage => ({ slug, path: pathOf(slug), md: `${pathOf(slug)}.md`, title, description, body, seoTitle, updated: NEWEST });

export function alternativesPage(t: Tool): DocPage {
  // the same kind first (web tools for a web tool, product platforms for a product one), then the rest, never GA4 itself
  const pool = TOOLS.filter(o => o.id !== t.id && o.id !== "google-analytics");
  const others = [...pool.filter(o => o.kind === t.kind), ...pool.filter(o => o.kind !== t.kind)].slice(0, 5);
  const product = t.kind === "product";
  const peers = others.filter(o => o.kind === "product").map(o => o.name);
  const list = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] ?? "");
  // for a product platform, answer "what replaces it" with the other product platforms first, and say plainly that we're web analytics
  const lead = product
    ? `${t.name} is ${t.what}. The closest ${t.name} alternatives are ${list(peers)}: product analytics for an app's events. If what you need is analytics for a website that your agent (Claude, Cursor, Codex) reads and explains, [nextanalytica](/) is built for that instead.`
    : `${t.name} is ${t.what}. People look for an alternative when it doesn't fit how they work. If your agent (Claude, Cursor, Codex) should read your analytics and tell you what changed, [nextanalytica](/) is built for that; ${others.slice(0, 3).map(o => o.name).join(", ")} and others fit other needs.`;
  const testers = others.filter(o => has(o, "experiments")).map(o => o.name);
  const body = [
    lead,
    "",
    `We checked each tool on its own pages on ${checkedOn([t, ...others])}.`,
    "",
    `## Why look for ${/^[AEIOU]/i.test(t.name) ? "an" : "a"} ${t.name} alternative?`,
    "",
    ...t.limits!.map(l => `- ${l}`),
    "",
    ...(product && testers.length ? [
      `## Which ${t.name} alternatives run experiments?`,
      "",
      `${list(testers)} run experiments (A/B tests) next to their analytics, by their own pages. nextanalytica doesn't run experiments: it reads a website's visits, sources and conversions, so it can show what changed after you ship one.`,
      "",
    ] : []),
    "## How do the alternatives compare?",
    "",
    "| Tool | Best for | Cookies | Self-hosting | Agent access (MCP) |",
    "| --- | --- | --- | --- | --- |",
    row(t),
    row(US),
    ...others.map(row),
    "",
    "## nextanalytica",
    "",
    "Web analytics built for your agent. You add one MCP address, sign in, and ask about your site.",
    "",
    "- **It counts before consent:** no cookie until a visitor agrees, so people who never answer your banner still count.",
    "- **It sees AI traffic:** ChatGPT, Claude and Perplexity as their own channel, AI crawlers from your server, and which visits followed an assistant's fetch. See [AI traffic analytics](/docs/tracking/ai-traffic).",
    "- **It reads your other sources:** Search Console, GA4, Bing Webmaster Tools, ChatGPT Ads and Odoo, next to your visits.",
    "- **It watches for you:** skills check the numbers on a schedule and tell your team what changed.",
    "",
    "Not the right pick if you want a dashboard to look at or need to host analytics yourself.",
    "",
    ...others.flatMap(o => [`## ${o.name}`, "", `${o.name[0]!.toUpperCase()}${o.name.slice(1)} is ${o.what}.${cmpUrl(o) ? ` See [nextanalytica vs ${o.name}](${cmpUrl(o)}).` : ""}`, ""]),
    "## Which one should you pick?",
    "",
    "- You'd rather ask your agent than open a dashboard: **nextanalytica**.",
    ...others.map(o => `- ${o.bestFor}: **${o.name}**.`),
    "",
    "This command adds nextanalytica to Claude Code:",
    "",
    "```bash",
    "claude mcp add --transport http nextanalytica https://mcp.nextanalytica.app/mcp",
    "```",
    "",
    "## Next steps",
    "",
    ...(cmpUrl(t) ? [`- [nextanalytica vs ${t.name}](${cmpUrl(t)})`] : []),
    "- [Web analytics tools](/docs/compare/web-analytics-tools)",
    "- [Google Analytics alternatives](/docs/compare/google-analytics-alternatives)",
  ].join("\n");
  const seo = [`${t.name} Alternatives (2026): Compared for Developers`, `${t.name} Alternatives (2026)`].find(s => s.length <= 60)!;
  const description = product
    ? `${t.name} alternatives compared: ${list(peers)} for product analytics, and nextanalytica for a website your agent reads.`
    : `${t.name} alternatives compared: nextanalytica and other analytics tools on cookies, self-hosting, agent access and what each fits best.`;
  return page(alternativesSlug(t), `${t.name} alternatives`, description.slice(0, 159), body, seo);
}

/** "Best analytics for…" pages: a filter over the same records. */
const BEST: { slug: string; title: string; seo: string; description: string; lead: string; pick: (t: Tool) => boolean; why: (t: Tool) => string; us?: string }[] = [
  { slug: "compare/open-source-analytics", title: "Open-source analytics", seo: "Open-Source Web Analytics You Can Host Yourself (2026)",
    description: "Open-source web analytics you can host yourself: Plausible Community Edition, Umami and Matomo compared, and when hosted analytics fits better.",
    lead: "The open-source web analytics you can host yourself are Plausible Community Edition, Umami and Matomo. Hosting means you keep the data on your servers and run the updates. If you'd rather not run a server and want your agent to read your analytics, [nextanalytica](/) is hosted, in the EU, and built for that.",
    pick: t => !!t.selfHost && t.selfHost !== "No" && !t.selfHost.startsWith("A hobby"), why: t => (t.selfHost === "Yes" ? `Self-hosted${t.license ? `, ${t.license}` : ""}` : t.selfHost!),
    us: "nextanalytica isn't open source and can't be self-hosted; it's hosted in the EU (Nuremberg) and reads like an API for your agent." },
  { slug: "compare/eu-hosted-analytics", title: "EU-hosted analytics", seo: "European Google Analytics Alternatives: EU-Hosted Analytics",
    description: "European alternatives to Google Analytics that keep data in the EU: nextanalytica, Matomo Cloud and Fathom on where data lives and agent access.",
    lead: "If your analytics data should stay in the EU, check where each tool's cloud keeps it. [nextanalytica](/) keeps your project's data in Nuremberg, Matomo Cloud keeps it in Frankfurt, and Fathom keeps EU visitors' personal data in the EU. Hosting a tool yourself, such as Umami or Plausible Community Edition, puts the data wherever your servers are.",
    pick: t => !!t.dataIn, why: t => t.dataIn!,
    us: "nextanalytica keeps each project's data in the region you choose when you add it; the EU (Nuremberg) is open today, and the region can't change later. See [Projects and regions](/docs/getting-started/projects-and-regions)." },
  { slug: "compare/cookieless-analytics-tools", title: "Cookieless analytics tools", seo: "Cookieless Analytics Tools Compared (2026)",
    description: "Analytics tools that count without cookies: nextanalytica, Plausible, Fathom, Umami, Pirsch, Swetrix and more, on agent access and where data lives.",
    lead: "These analytics tools count visits without setting a cookie. Most never set one; [nextanalytica](/) counts without cookies until a visitor agrees, then keeps a first-party id so returning visitors count once. How it works: [Cookieless counting and consent](/docs/tracking/cookieless-and-consent).",
    pick: t => !!t.cookies && /^(None|No tracking cookies)/.test(t.cookies), why: t => t.bestFor,
    us: "nextanalytica counts without cookies until a visitor agrees, so people who never answer your banner still count, and your agent reads the numbers over MCP." },
  { slug: "compare/real-time-analytics", title: "Real-time analytics", seo: "Real-Time Website Analytics: Tools Compared",
    description: "Website analytics that shows who's on the site right now: nextanalytica, Clicky, StatCounter and Lodd, compared on live views and agent access.",
    lead: "Real-time website analytics shows who's on your site right now: during a launch, a campaign send or an outage. [nextanalytica](/) answers \"Who's on the site right now?\" with the visitors and page views of the last five minutes; Clicky and StatCounter show a live feed in their dashboards.",
    pick: t => !!t.realtime, why: t => t.realtime!,
    us: "Ask your agent \"Who's on the site right now?\": `get_live` returns visitors and page views in the last five minutes, with their pages and channels." },
  { slug: "compare/analytics-for-ai-agents", title: "Analytics for AI agents", seo: "Web Analytics Built for AI Agents (2026)",
    description: "Web analytics built for an agent rather than a dashboard: nextanalytica, Lodd, mcp-analytics, Clerion and Clicky, on how the agent reads them.",
    lead: "A few analytics tools are built for an agent first, so Claude, Cursor or Codex is the way in rather than a dashboard. [nextanalytica](/) is one, with checks on a schedule, your team's memory and your other sources next to your visits.",
    pick: t => has(t, "agent-first") && ownMcp(t), why: t => t.mcp!,
    us: "nextanalytica adds what small agent-first tools don't: skills that run on a schedule, your team's goal and memory, and Search Console, GA4 and AI traffic next to your visits." },
  { slug: "compare/web-analytics-for-developers", title: "Web analytics for developers", seo: "Web Analytics for Developers: Tools With an MCP Server",
    description: "Web analytics developers can read from their editor: every tool with its own MCP server, from nextanalytica to Plausible, Umami and Rybbit.",
    lead: "Developers increasingly read analytics where they code: in Claude Code, Cursor or Codex, through an MCP server. These tools have one of their own. [nextanalytica](/) is built around it, so the agent that ships your code also reads what it did.",
    pick: t => t.kind === "web" && ownMcp(t), why: t => t.mcp!,
    us: "After a deploy, ask \"Did I break anything?\": nextanalytica compares the release with the last one, from real visits. See [Check your work](/docs/model-context-protocol/check-your-work)." },
  { slug: "compare/analytics-for-startups", title: "Analytics for startups", seo: "Analytics for Startups: Hosted, Cookieless, Agent-Ready",
    description: "Analytics for a startup team with no time for a dashboard: hosted, cookieless tools with their own MCP server, compared.",
    lead: "A startup needs analytics that's set up in minutes, doesn't need a banner team, and that the founders' agents can read. These tools are hosted, count without cookies and have their own MCP server. [nextanalytica](/) adds checks on a schedule that tell the team what changed.",
    pick: t => t.selfHost !== "Yes" && !!t.cookies && /^None/.test(t.cookies) && ownMcp(t), why: t => t.bestFor,
    us: "Your agent adds the tag, sets your goal and checks every Monday what moved it. See [Automatic weekly website report](/docs/skills/weekly-website-report)." },
  { slug: "compare/analytics-for-saas", title: "Analytics for SaaS", seo: "Analytics for SaaS: Funnels and Revenue Tools Compared",
    description: "Analytics for a SaaS: tools with both funnels and revenue tracking, so you see where sign-ups drop and which channels pay.",
    lead: "A SaaS needs two things from analytics: where people drop between pricing and sign-up, and which channels bring paying customers. These tools have both funnels and revenue tracking. [nextanalytica](/) reads them with your agent, next to Search Console and AI traffic.",
    pick: t => has(t, "funnels") && has(t, "revenue"), why: t => t.bestFor,
    us: "Ask \"Where do people drop between /pricing and /signup?\" and \"Revenue by channel this month\". See [Revenue tracking](/docs/learn/revenue-tracking)." },
  { slug: "compare/analytics-for-side-projects", title: "Analytics for side projects", seo: "Simple Analytics for Side Projects and Small Sites",
    description: "Simple, cookie-free analytics for a side project or a small site: GoatCounter, Plausible, Fathom, Pirsch and more, and when your agent should read it.",
    lead: "A side project needs a count of visits and where they came from, with no banner and nothing to maintain. These tools keep it simple. If you already build with an agent, [nextanalytica](/) lets the same agent read your numbers.",
    pick: t => has(t, "simple") && !!t.cookies && /^(None|No tracking)/.test(t.cookies), why: t => t.bestFor },
  { slug: "compare/analytics-with-revenue-tracking", title: "Analytics with revenue tracking", seo: "Website Analytics With Revenue Tracking, Compared",
    description: "Website analytics that ties revenue to the visit and channel it came from: nextanalytica, Plausible, Umami, Pirsch, Swetrix and Lodd.",
    lead: "Revenue tracking ties each order to the visit, channel and campaign it came from, so you see which channels pay, not only which bring traffic. These tools record revenue. [nextanalytica](/) also counts revenue in visits that followed an AI assistant's fetch.",
    pick: t => has(t, "revenue"), why: t => t.bestFor,
    us: "Record an order with `order({ ref, value, currency })`, from the page or your server. See [Revenue tracking](/docs/learn/revenue-tracking)." },
  { slug: "compare/analytics-with-funnels", title: "Analytics with funnels", seo: "Website Analytics With Funnels: Tools Compared",
    description: "Website analytics with funnels, to see the step where people leave: nextanalytica, Plausible, Umami, Matomo, Pirsch, Swetrix, Rybbit and Lodd.",
    lead: "A funnel shows how many visitors reach each step, from landing page to sign-up, and where most leave. These tools have funnels. With [nextanalytica](/), you ask for one in words: \"Where do people drop between /pricing and /signup?\"",
    pick: t => has(t, "funnels"), why: t => t.bestFor,
    us: "Your agent builds the funnel from your question and can split it by channel or device." },
  { slug: "compare/analytics-with-alerts", title: "Analytics with alerts and reports", seo: "Website Analytics With Alerts and Scheduled Reports",
    description: "Website analytics that tells you about changes without being asked: email reports, traffic alerts and checks on a schedule, compared.",
    lead: "Analytics is only useful if someone looks. These tools send something on their own: email reports, traffic alerts or checks on a schedule. [nextanalytica](/) goes furthest: its skills run on your own Claude and write what changed and what to fix.",
    pick: t => !!t.schedule, why: t => t.schedule!,
    us: "The Weekly check-up writes five lines every Monday: the week against your goal and next week's goals. See [Automatic weekly website report](/docs/skills/weekly-website-report)." },
  { slug: "compare/self-hosted-analytics-with-mcp", title: "Self-hosted analytics with MCP", seo: "Self-Hosted Analytics With an MCP Server",
    description: "Self-hosted web analytics your agent can read: Umami, Swetrix and Rybbit have their own MCP servers. And when hosted analytics fits better.",
    lead: "If you host analytics yourself and want your agent to read it, these open-source tools have their own MCP servers. If you'd rather not run a server, [nextanalytica](/) is hosted in the EU and built around its MCP server.",
    pick: t => (t.selfHost === "Yes" || t.selfHost === "Community Edition") && ownMcp(t), why: t => t.mcp!,
    us: "nextanalytica can't be self-hosted; it's hosted in the EU (Nuremberg), with nothing to install." },
  { slug: "compare/web-analytics-with-session-replay", title: "Web analytics with session replay", seo: "Web Analytics With Session Replay: Tools Compared",
    description: "Web and product analytics with session replay: Umami, Swetrix, Rybbit, StatCounter, Matomo, PostHog and more. nextanalytica doesn't record sessions.",
    lead: "Session replay records what a visitor did on the page, so you can watch where they got stuck. These tools offer it. [nextanalytica](/) doesn't record sessions; it tells you where people leave and why with numbers your agent reads, and runs next to a replay tool.",
    pick: t => has(t, "replay"), why: t => t.bestFor,
    us: "nextanalytica has no session replay. It shows the pages people leave on phones and the form field where they give up, and the Landing page fixes skill writes the text to change." },
  { slug: "compare/ai-traffic-analytics-tools", title: "AI traffic analytics tools", seo: "AI Traffic Analytics Tools: Who Tracks ChatGPT Visits",
    description: "Analytics tools that show traffic from ChatGPT and other AI assistants: GA4, Matomo, Clerion and nextanalytica, and what each one sees.",
    lead: "AI traffic analytics shows visits from ChatGPT, Perplexity, Claude and other assistants. GA4 has an AI Assistant channel, Matomo reports AI chatbot visits, Clerion reports AI referrals. [nextanalytica](/) also joins each visit to the page the assistant fetched before it, and counts AI crawlers from your server.",
    pick: t => has(t, "ai-traffic"), why: t => t.bestFor,
    us: "See which pages ChatGPT reads because people ask, and what the visits after lead to. See [AI traffic analytics](/docs/tracking/ai-traffic)." },
  { slug: "compare/analytics-for-small-business", title: "Analytics for small business", seo: "Simple Website Analytics for Small Business (2026)",
    description: "Simple website analytics for a small business: one clean dashboard, no cookie banner, or an agent that tells you what changed. Compared.",
    lead: "A small business needs to know how many people came, from where, and whether it's going up. These tools keep it to one simple page. If you'd rather be told than look, [nextanalytica](/) checks the numbers every week and writes what changed.",
    pick: t => has(t, "simple"), why: t => t.bestFor },
  { slug: "compare/analytics-for-agencies", title: "Analytics for agencies", seo: "Analytics for Agencies: Client Reports Compared",
    description: "Analytics for agencies that report to clients: tools with scheduled email reports, and an agent that writes what changed in plain words.",
    lead: "An agency needs reports clients read. These tools email reports on a schedule. [nextanalytica](/) writes the week in five plain lines, against the client's goal, from your own agent.",
    pick: t => !!t.schedule && /email/i.test(t.schedule), why: t => t.schedule!,
    us: "Each client site is its own project, with its own goal; the Weekly check-up writes the week against it." },
];

export const bestSlugs = () => BEST.map(b => b.slug);

export function bestPages(): DocPage[] {
  return BEST.map(b => {
    const picked = TOOLS.filter(b.pick);
    const body = [
      b.lead,
      "",
      `We checked each tool on its own pages on ${checkedOn(picked)}.`,
      "",
      "## How do they compare?",
      "",
      "| Tool | Why it's here | Cookies | Agent access (MCP) |",
      "| --- | --- | --- | --- |",
      ...picked.map(t => `| ${cmpUrl(t) ? `[${t.name}](${cmpUrl(t)})` : t.name} | ${b.why(t)} | ${cell(t.cookies)} | ${cell(t.mcp)} |`),
      ...(b.pick(US) ? [`| nextanalytica | ${b.why(US)} | ${cell(US.cookies)} | ${cell(US.mcp)} |`] : []),
      "",
      ...picked.flatMap(t => [`## ${t.name}`, "", `${t.name} is ${t.what}.${cmpUrl(t) ? ` See [nextanalytica vs ${t.name}](${cmpUrl(t)}).` : ""}`, ""]),
      "## Where does nextanalytica fit?",
      "",
      b.us ?? "",
      "",
      "Your agent reads your visits next to Search Console, GA4 and AI traffic, and skills check the numbers on a schedule. This command adds it to Claude Code:",
      "",
      "```bash",
      "claude mcp add --transport http nextanalytica https://mcp.nextanalytica.app/mcp",
      "```",
      "",
      "## Next steps",
      "",
      "- [Web analytics tools](/docs/compare/web-analytics-tools)",
      "- [Google Analytics alternatives](/docs/compare/google-analytics-alternatives)",
      "- [Cookieless counting and consent](/docs/tracking/cookieless-and-consent)",
    ].join("\n");
    return page(b.slug, b.title, b.description, body, b.seo);
  });
}

/** "nextanalytica vs X" for tools with no hand-written page: the same sections as the hand-written ones, from the record. */
export const vsFor = () => TOOLS.filter(t => !t.compare && t.strengths);
export const vsSlug = (t: Tool) => `compare/${t.id}`;

export function vsPage(t: Tool): DocPage {
  const noMcp = !t.mcp || t.mcp.startsWith("Not found");
  const rows: [string, string | undefined, string | undefined][] = [
    ["Made for", US.bestFor, t.bestFor], ["Agent access (MCP)", US.mcp, t.mcp], ["Cookies", US.cookies, t.cookies],
    ["Self-hosting", US.selfHost, t.selfHost], ["Checks on a schedule", US.schedule, t.schedule], ["Where data lives", US.dataIn, t.dataIn],
    ["Live view", US.realtime, t.realtime], ["Open source", "No", t.license],
  ];
  const diff = t.kind === "product"
    ? `What it's for. ${t.name} is product analytics: it follows people through an app's events. nextanalytica is web analytics for your site, read by your agent: where visitors come from, what they convert on, what AI assistants send you, and what changed this week.`
    : noMcp
      ? `Who reads the numbers. ${t.name} is made for people in its dashboard, and we found no MCP server on its site. nextanalytica is made for your agent: it reads your visits next to Search Console, GA4 and AI traffic, explains why a number moved, and skills check the numbers on a schedule.`
      : `What the agent gets. For ${t.name}: ${t.mcp![0]!.toLowerCase()}${t.mcp!.slice(1)}. nextanalytica's is the main way in: your visits next to Search Console, GA4 and AI traffic, your team's memory, and skills that check the numbers on a schedule.`;
  const body = [
    `${t.name} is ${t.what}. [nextanalytica](/) is web analytics your agent (Claude, Cursor, Codex) reads over MCP, with checks on a schedule.`,
    "",
    `We checked ${t.name}'s side on its own pages on ${new Date(`${t.checked}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" })}: ${t.sources.map((s, i) => `[${i === 0 ? "its site" : s.includes("github.com") ? "its code" : "its docs"}](${s})`).join(", ")}.`,
    "",
    "## What's the main difference?",
    "",
    diff,
    "",
    "## How do they compare?",
    "",
    `| | nextanalytica | ${t.name} |`,
    "| --- | --- | --- |",
    ...rows.filter(([, , them]) => them).map(([l, us, them]) => `| ${l} | ${us ?? "Not stated"} | ${them} |`),
    "",
    `## When is ${t.name} the better choice?`,
    "",
    t.strengths!,
    "",
    "## When is nextanalytica the better choice?",
    "",
    "When you'd rather ask your agent than open a dashboard: it reads your visits next to your sources, explains why a number moved, shows what AI assistants send you, and skills report what changed without anyone asking.",
    "",
    "## Can I use both?",
    "",
    `Yes. Our tag runs next to ${t.name}'s, and each counts on its own.`,
    "",
    "## Next steps",
    "",
    ...(t.limits?.length ? [`- [${t.name} alternatives](/docs/${alternativesSlug(t)})`] : []),
    "- [Quickstart](/docs/getting-started/quickstart)",
    "- [Compare all](/docs/compare)",
  ].join("\n");
  const seo = [`nextanalytica vs ${t.name}: a Dashboard or Your Agent`, `nextanalytica vs ${t.name} (2026)`, `nextanalytica vs ${t.name}`].find(s => s.length <= 60)!;
  return page(vsSlug(t), `nextanalytica vs ${t.name}`, `nextanalytica vs ${t.name}: who reads the numbers, agent access, cookies, hosting and when each is the better choice.`.slice(0, 159), body, seo);
}

export const competitorPages = (): DocPage[] => [...alternativesFor().map(alternativesPage), ...bestPages(), ...vsFor().map(vsPage)];
export const toolById = byId;
