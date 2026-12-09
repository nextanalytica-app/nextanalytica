/**
 * The public site as text, for agents and search engines. The web app is a client-rendered SPA, so without this every
 * address answered the same empty shell. At build time (`site.plugin.ts`) these pages are written into `dist`:
 *
 * - one HTML file per public page, with its own title, description and canonical address, and the page's words inside
 *   `#root` (hidden while JavaScript runs; React replaces them on its first render);
 * - a markdown copy of each page (`/index.md`, `/security.md`, ...), each opening with a pointer to `/llms.txt`; Caddy
 *   also answers a page's own address with it for `Accept: text/markdown` and for agents fetching for a user;
 * - `/mcp.md`, the MCP brief an agent reads to decide whether we fit (its tool list is the server's own, `mcp-tools.json`);
 * - `/llms.txt` with instructions for agents, `/llms-full.txt`, `/robots.txt` (the `.md` copies stay out of search
 *   engines) and `/sitemap.xml`.
 *
 * The landing's own words live here too, so the screen and the text an agent reads never drift apart.
 */
import { SETUP_STEPS, setupMarkdown } from "@nextanalytica/core/agent-setup";
// the meters without their prices: never core's plans module, which would put the unit prices in the public bundle
import { METER_IDS, METER_INFO, TRIAL_DAYS, type Meter } from "@nextanalytica/core/meters";
import { BUILTIN_SKILLS, describeCron } from "@nextanalytica/core/skills";
import { SOURCES } from "@nextanalytica/core/sources";
import { CHANGES, LEGAL, LEGAL_UPDATED } from "./legal.ts";
import { AD_ACCOUNT_NOTE } from "@nextanalytica/core/meters";
import TOOLS from "./mcp-tools.json";
import { API_HOST, APP_URL, CURSOR_INSTALL, INSTALL, MCP_URL, PLATFORMS } from "./tag.ts";

/** The public site's canonical address (the bare domain; the dashboard host serves the same build). */
export const SITE_URL = "https://nextanalytica.app";
/** The code. Private until the core is opened: the header's link to it must not ship before that day. */
export const REPO_URL = "https://github.com/nextanalytica-app/nextanalytica";

// ---- The landing's words (screens/Public.tsx shows them)

export const HERO = {
  h: "Web analytics you can talk to",
  body: "Ask Claude Code, Cursor or Codex what changed on your site or app. It answers with the numbers and a fix to try.",
  privacy: "Free during the beta. Privately, on your terms.",
};

/**
 * Who we are, in one sentence, for agents and search: the first thing llms.txt says and the opening of every page an
 * agent reads. Change it here and everywhere follows.
 */
export const ONE_LINER = "nextanalytica is headless web analytics for your own AI agent: one tag collects your site's visits, your agent (Claude, Cursor, Codex or any MCP client) reads them through our MCP server, and skills on a schedule tell your team what changed and what to fix.";

/** The four "How it works" cards: key, name, line. */
export const STEP_TEXT: [string, string, string][] = [
  ["s-ai", "Copy the setup message", "One message, and your agent sets it up"],
  ["s-tag", "Add the tag", "Your agent can add it for you"],
  ["s-sk", "Choose what to monitor", "Skills on a schedule tell you in chat what they find"],
  ["s-ask", "Ask your agent", "It reads the numbers and tells you what to fix"],
];

/** From the landing: one message connects a new person's agent, signs them in and adds the tag. */
export const genericOnboard = `Set up nextanalytica for my website. If you can read web pages, follow ${SITE_URL}/setup.md; otherwise these steps. If you already have the nextanalytica tools (get_context, list_projects), skip the first step; never remove or add again a nextanalytica server that works. If one at this address is there but doesn't work (a 401, or only a reconnect tool: its key was revoked or expired), remove it and add it again without a key.
To connect in Claude Code: claude mcp add --transport http nextanalytica ${MCP_URL}
In the Claude app: Settings, Connectors, Add custom connector, paste the address, Connect.
If you already have a server named nextanalytica at another address, tell me and don't use it.
${setupMarkdown(MCP_URL, APP_URL, { wizard: true })[0]}
   Signing in is my step: tell me in one line how to do it (in Claude Code: /mcp, then nextanalytica), then wait until I say I'm in.
${setupMarkdown(MCP_URL, APP_URL, { wizard: true }).slice(1).join("\n")}
Ask before you commit or deploy, and when the first visits arrive, tell me in two lines what you see.`;

// ---- Pages as blocks, rendered to both markdown and HTML

/** Inline text may hold `code`, **bold** and [links](https://...). */
export type Block = { h1: string } | { h2: string } | { p: string } | { ul: string[] } | { ol: string[] } | { pre: string };

export interface SitePage {
  /** The address, with no trailing slash except the root. */
  path: string;
  /** Where its markdown copy is served. */
  md: string;
  title: string;
  /** For search results and link previews; kept under 160 characters. */
  description: string;
  /** YYYY-MM-DD, for the sitemap. */
  updated: string;
  blocks: Block[];
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** "November 16, 2026" → "2026-11-16", with no time zone involved. */
export function isoDay(s: string): string {
  const m = /^([A-Za-z]+) (\d{1,2}), (\d{4})$/.exec(s.trim());
  const month = m ? MONTHS.indexOf(m[1]!.toLowerCase()) : -1;
  if (!m || month < 0) throw new Error(`not a date like "November 16, 2026": ${s}`);
  return `${m[3]}-${String(month + 1).padStart(2, "0")}-${m[2]!.padStart(2, "0")}`;
}

const DRAFT = "Draft: a lawyer reviews it and fills in the parts in [brackets] before launch.";
const latest = CHANGES[0]!;

/**
 * The sources open in production today, in the order the docs list them (Learn > Sources). Stripe connects with the
 * customer's restricted key, so it's open with no app of ours.
 */
export const OPEN_SOURCES = ["gsc", "ga4", "bing-webmaster", "chatgpt-ads", "odoo", "shopify", "stripe"];
/**
 * Sources in their vendor's review: Google Ads waits for the access level Google grants our Cloud project (a setting read
 * in ee/), Meta Ads for App Review of `ads_read`. Their docs pages are public, since the reviewers read them, and say
 * they aren't open yet; each moves to OPEN_SOURCES the day it opens.
 */
export const REVIEW_SOURCES = ["gads", "meta"];
const openSources = () => OPEN_SOURCES.map(k => SOURCES.find(s => s.kind === k)!).filter(Boolean);
const openSourceNames = () => openSources().map(s => s.name).join(", ");
const frameworks = () => PLATFORMS.flatMap(([, list]) => list.map(([, name]) => name));

function landing(): SitePage {
  return {
    path: "/", md: "/index.md",
    title: "nextanalytica: web analytics your agent reads over MCP",
    description: "Web analytics your agent reads over MCP. Add one tag, connect Claude, Cursor or Codex, and ask what changed and what to fix. 13 months of history free.",
    updated: isoDay(latest[1]),
    blocks: [
      { h1: `nextanalytica: ${HERO.h.toLowerCase()}` },
      { p: ONE_LINER },
      { p: `${HERO.body} ${HERO.privacy}` },
      { h2: "How it works" },
      { ol: STEP_TEXT.map(([, name, line]) => `**${name}.** ${line}.`) },
      { h2: "Install the nextanalytica MCP" },
      { ul: [
        `MCP server: \`${MCP_URL}\` (remote, HTTP transport). Each person signs in with their own account through OAuth; there are no shared keys.`,
        ...INSTALL.map(i => `${i.name}: ${i.text === MCP_URL ? "the address above" : `\`${i.text}\``}${i.link ? `, or [${i.link.label}](${i.link.href})` : ""}. ${i.then}`),
        "Other agents: add the same address as a remote MCP server.",
        `Projects (one per website) are added at [${APP_URL.replace("https://", "")}](${APP_URL}).`,
      ] },
      { p: "Or paste this message into your agent, and it does the setup with you:" },
      { pre: genericOnboard },
      { h2: "Add the tag" },
      { p: `Your agent calls \`get_tag\` for your site and adds the tag to its code. It works with ${frameworks().join(", ")}, or any site where you can paste one line.` },
      { h2: "What your agent can read" },
      { ul: [
        "Visits, pages, sources and channels, by day. People who arrive from AI assistants such as ChatGPT, Perplexity and Claude are their own channel.",
        "Trends, funnels, retention and paths, from one `query` tool.",
        "Conversions you define, dated business events (launches, campaigns, price changes) and what changed, with `find_changes`.",
      ] },
      { p: "Sources a project can connect, read only:" },
      { ul: openSources().map(s => `**${s.name}.** ${s.desc}`) },
      { h2: "Built-in skills" },
      { p: "Skills are instructions your agent runs for you. Switch one on and give it a schedule; it runs on the Claude Code of someone on your team who allowed it, never on our own AI, and tells you in chat what it finds." },
      { ul: BUILTIN_SKILLS.map(s => `**${s.name}.** ${s.description} ${s.schedule ? `${describeCron(s.schedule)}.` : "When you ask."}${s.needs ? ` Needs ${s.needs}.` : ""}`) },
      { h2: "Pricing" },
      { p: `13 months of history are free, and so are ${freeParts()}. No card. Events are never stopped; to go past the free orders, ad account or scheduled runs, add a card and pay only for what's above them. During the beta nothing is charged. [Pricing](${SITE_URL}/pricing.md).` },
      { h2: "Privacy and security" },
      { p: `${LEGAL.security.lede} No IP addresses are stored. Read [Security](${SITE_URL}/security) and [Privacy](${SITE_URL}/privacy).` },
      { h2: "More" },
      { ul: [
        `[Changes](${SITE_URL}/changes): what shipped, release by release. Latest: ${latest[0]}, ${latest[1]}.`,
        `[Terms](${SITE_URL}/terms)`,
        `[Platform](${SITE_URL}/platform.md): everything nextanalytica offers, in four layers.`,
        `[Pricing](${SITE_URL}/pricing.md): each meter's free part; past the free orders, ad account or scheduled runs, a card.`,
        `[Install](${SITE_URL}/install.md): where the tag goes in each framework.`,
        `[FAQ](${SITE_URL}/faq.md): questions people and agents ask before choosing.`,
        `[MCP brief](${SITE_URL}/mcp.md): for agents deciding whether nextanalytica fits, with every tool.`,
        `[llms.txt](${SITE_URL}/llms.txt): this site, for agents.`,
      ] },
    ],
  };
}

function legal(page: keyof typeof LEGAL): SitePage {
  const L = LEGAL[page];
  return {
    path: `/${page}`, md: `/${page}.md`,
    title: `${L.h} | nextanalytica`,
    // the description leaves out who we are: a sentence that starts with the company goes, elsewhere it reads "us"
    description: clip(L.lede.replace(/\s*WEBMURAL LLC \(“we”\)[^.]*\./g, "").replace(/WEBMURAL LLC, a company registered in Ukraine \(code \d+\),/g, "us")),
    updated: isoDay(LEGAL_UPDATED),
    blocks: [
      { h1: L.h },
      { p: `Updated ${LEGAL_UPDATED}.${DRAFT_PAGES.has(`/${page}`) ? ` ${DRAFT}` : ""}` },
      { p: L.lede },
      ...L.s.flatMap(([h, t], i): Block[] => [{ h2: `${i + 1}. ${h}` }, { p: t }]),
    ],
  };
}

function changes(): SitePage {
  return {
    path: "/changes", md: "/changes.md",
    title: "Changes | nextanalytica",
    description: "What shipped in nextanalytica, release by release, newest first.",
    updated: isoDay(latest[1]),
    blocks: [
      { h1: "Changes" },
      { p: "What shipped in nextanalytica, release by release, newest first." },
      ...CHANGES.flatMap(([v, d, items]): Block[] => [{ h2: `${v}, ${d}` }, { ul: items }]),
    ],
  };
}

/**
 * The AI visibility checker (/tools/ai-visibility-check; the check itself is apps/api aicheck.ts): its words, shared by
 * the prerendered page and its screen (screens/AiCheck.tsx). Each check: its key, its name, why it matters, the fix.
 */
export const AI_CHECK = {
  path: "/tools/ai-visibility-check",
  h: "AI visibility checker",
  updated: "December 1, 2026",
  lede: "Can ChatGPT, Claude and Perplexity read your website? Type your domain: we read it the way AI crawlers do, before any script runs, and show what each one gets. Free, no sign-up, no email.",
  checks: [
    ["robots", "AI search bots are let in", "robots.txt decides which AI bots may read your pages. The ones that build AI search, and the ones that fetch a page when someone asks about it, should be let in. Training crawlers are your choice.", "Remove the Disallow rules for the blocked bots, or give each its own group with Allow: /."],
    ["index", "Nothing asks to keep the page out of search", "A noindex in a meta robots tag or the X-Robots-Tag header keeps a page out of search indexes, and out of the AI answers that draw on them, even when robots.txt lets every crawler in.", "Remove noindex from the home page's meta robots tag or X-Robots-Tag header: a staging setting left on is the usual cause."],
    ["firewall", "A request as GPTBot gets your page", "We ask for your home page with GPTBot's user agent. A firewall or CDN that refuses it likely turns away other AI crawlers too. We send it from our server, not from OpenAI's addresses, so a firewall that checks addresses may still let the real GPTBot in.", "Check your CDN's or firewall's bot settings: some block AI crawlers by default."],
    ["text", "Your words are in the HTML", "Most AI crawlers don't run JavaScript: they read the HTML your server sends. Fewer than 300 words there usually means scripts fill the page in.", "Render the page on the server, or prerender it."],
    ["llms", "llms.txt is there", "An llms.txt file at your site's root lists your key pages in markdown, for the agents and AI tools that look for it.", "Add /llms.txt: your name, a line on what you do, and links to your main pages."],
    ["schema", "schema.org says who you are", "JSON-LD with Organization, LocalBusiness or Person tells crawlers who is behind the site, so they don't have to guess.", "Add a JSON-LD block with your organization's name, logo and links."],
    ["card", "Link card tags are set", "When someone shares your page in a chat, the card comes from og:title, og:description and og:image.", "Add the missing Open Graph tags to your pages' head."],
    ["canonical", "The canonical names the page itself", "The canonical link tells crawlers which address is the page's own. Missing, or pointing at another address, and search engines may file the page under the wrong one.", "Add <link rel=\"canonical\"> with the address the page answers at after redirects."],
    ["sitemap", "Crawlers can find a sitemap", "A sitemap lists the pages you want read, so crawlers don't depend on following links.", "Add a Sitemap: line with your sitemap's address to robots.txt."],
  ] as [key: string, name: string, why: string, fix: string][],
  /** The AI bots it reads robots.txt for, by why they come (apps/api aicheck.ts, AI_ROBOTS). */
  purposes: [
    ["search", "Build AI search", "OAI-SearchBot, Claude-SearchBot, PerplexityBot, Meta-WebIndexer, Amzn-SearchBot, MistralAI-Index and Bytespider"],
    ["user_fetch", "Fetch a page when a person asks", "ChatGPT-User, Claude-User, Perplexity-User, Meta-ExternalFetcher, Amzn-User, MistralAI-User and DuckAssistBot"],
    ["training", "Collect pages to train models", "GPTBot, ClaudeBot, Google-Extended, Applebot-Extended, Meta-ExternalAgent, Amazonbot, MistralAI-Training and CCBot"],
  ] as [key: string, name: string, bots: string][],
  cantSee: "What an outside check can't see: whether GPTBot, ClaudeBot and the others actually come, which pages they read, and whether ChatGPT, Claude and Perplexity send you visitors. nextanalytica counts both: a tag for visits, with AI assistants as their own channel, and a small sender on your server for AI crawlers. Your agent reads them over MCP.",
  free: "Yes. No sign-up and no email. A domain's result is kept for an hour, and you can run 10 checks in 10 minutes.",
};

function aiCheckPage(): SitePage {
  return {
    path: AI_CHECK.path, md: `${AI_CHECK.path}.md`,
    title: "AI Visibility Checker: Can ChatGPT Read Your Site? | nextanalytica",
    description: "Free AI visibility checker: can ChatGPT, Claude and Perplexity read your site? robots.txt for 22 AI bots, firewall, HTML text, llms.txt, schema and more.",
    updated: isoDay(AI_CHECK.updated),
    blocks: [
      { h1: AI_CHECK.h },
      { p: AI_CHECK.lede },
      { h2: "What does the checker look at?" },
      { ul: AI_CHECK.checks.map(([, name, why]) => `**${name}.** ${why}`) },
      { h2: "Which AI bots does it check?" },
      { ul: AI_CHECK.purposes.map(([, name, bots]) => `**${name}:** ${bots}.`) },
      { p: `Each one's page, and the rest: [AI crawlers list](${SITE_URL}/docs/tracking/ai-crawlers-list).` },
      { h2: "What can't it see?" },
      { p: `${AI_CHECK.cantSee} See [AI crawlers](${SITE_URL}/docs/tracking/ai-crawlers).` },
      { h2: "Is it free?" },
      { p: AI_CHECK.free },
      { h2: "How do well-known sites do?" },
      { p: `We read the sites of PostHog, Plausible, Vercel, Stripe, Webflow, OpenAI and others the same way: [AI visibility of well-known sites](${SITE_URL}${AI_CHECK.path}/sites).` },
    ],
  };
}

export function sitePages(): SitePage[] {
  return [landing(), legal("security"), legal("privacy"), legal("terms"), legal("subprocessors"), changes(), aiCheckPage()];
}

/** First sentences of a tool's description, up to about `n` characters. */
function brief(s: string, n = 280): string {
  if (s.length <= n) return s;
  const sentences = s.match(/[^.!?]+[.!?]+(\s|$)/g) ?? [s];
  let out = "";
  for (const x of sentences) { if ((out + x).length > n) break; out += x; }
  return (out || clip(s, n)).trim();
}

/**
 * The MCP brief: what an agent needs to decide whether nextanalytica fits its user's task and how to set it up. Only
 * markdown (`/mcp.md`), linked from llms.txt; the tool list comes from the server itself (lib/mcp-tools.json).
 */
export function mcpBrief(built = new Date().toISOString().slice(0, 10)): SitePage {
  const tools = TOOLS.tools.filter(t => !t.description.startsWith("The old name"));
  const line = (t: (typeof tools)[number]) => `\`${t.name}\`: ${brief(t.description)}`;
  return {
    path: "/mcp", md: "/mcp.md",
    title: "nextanalytica MCP server",
    description: "For AI agents that act for a user: what the nextanalytica MCP server does, when it fits, how to connect, and its tools.",
    updated: built,
    blocks: [
      { h1: "nextanalytica MCP server" },
      { p: `For AI agents that act for a user. Built ${built} from the server's own tool list. The full index for agents is [llms.txt](${SITE_URL}/llms.txt).` },
      { p: `${ONE_LINER} Everything it offers: [platform](${SITE_URL}/platform.md). Prices: [pricing](${SITE_URL}/pricing.md).` },
      { h2: "What to do for your user" },
      { ul: [
        `**They want nextanalytica connected to this client:** add the remote MCP server \`${MCP_URL}\`. In Claude Code: \`claude mcp add --transport http nextanalytica ${MCP_URL}\`. In the Claude app: Settings, Connectors, Add custom connector. Ask before you run a command on their machine.`,
        "**Signing in is their step:** the server uses OAuth in the browser (in Claude Code: `/mcp`, then nextanalytica). You cannot do it for them; tell them how in one line and wait.",
        `**They want their website measured:** call \`list_projects\`. If the site isn't there, they add it at ${APP_URL}. Then call \`get_tag\` for the site, add the tag to its code, and show them the change.`,
        "**They want an answer about their site:** call `get_context` for the project first, `describe_data` before asking for numbers, then `query`, `find_changes` or `get_dashboard`. Never invent a number; say what the data can't answer. In hosts that show MCP Apps (the Claude app and the web), `query` answers come with a chart the person can switch.",
        `**They want checks on a schedule:** \`list_skills\` shows the skills, \`get_skill\` loads one. Scheduled skills run on the Claude Code of a teammate who allowed it, never on our servers.`,
        `**They ask what's new:** read [Changes](${SITE_URL}/changes.md) before saying a capability doesn't exist.`,
      ] },
      { h2: "Summary" },
      { ul: [
        "**What it is:** a hosted MCP server over a website's analytics: visits, pages, sources and channels (AI assistants are their own channel), conversions, funnels, retention and paths, connected ad, search and revenue sources, the project's memory, skills and connectors.",
        `**Endpoint:** \`${MCP_URL}\` (streamable HTTP). Nothing to host.`,
        "**Auth:** OAuth per person, or a personal key made in the dashboard, sent as `Authorization: Bearer`. There are no shared keys.",
        "**Registry:** listed in the official MCP Registry as `app.nextanalytica/mcp` ([entry](https://registry.modelcontextprotocol.io/v0/servers?search=app.nextanalytica)).",
        `**Price:** every project starts free, with no card, and reading and calling tools are free. Each month has a free part of events, orders and scheduled runs, and one ad account is free. Events are never stopped. A project that needs more than its free orders, ad account or scheduled runs gets a ${TRIAL_DAYS}-day trial by itself, and after it a card; nothing is charged without the user's yes. We run no model: thinking happens on the user's own agent. Details: [pricing](${SITE_URL}/pricing.md).`,
        `**Data:** read [Security](${SITE_URL}/security.md) for how projects are kept apart and what is stored.`,
      ] },
      { h2: "When it fits" },
      { ul: [
        "The user wants to know how their website is doing and would rather ask in chat than learn a dashboard.",
        "They want to see visits from AI assistants (ChatGPT, Perplexity, Claude and others) next to search, ads and the rest.",
        `They want ${openSourceNames()} numbers read next to the visits they came from.`,
        "They want checks that run on a schedule and report in chat.",
      ] },
      { h2: "When it does not fit" },
      { ul: [
        "The data lives in another analytics tool and the user won't add our tag. This server reads nextanalytica projects only (GA4 can be connected as a source).",
        "Mobile apps: the tag is for websites for now.",
        "A long history right away: a project keeps 13 months (400 days), and tools refuse a period past what is kept.",
        "Bulk exports of raw events: this is a read API for agents, not an export pipeline.",
        "Session replays, feature flags and A/B tests: not offered.",
      ] },
      { h2: "Good to know" },
      { ul: [
        "Tools that change something (marked below) may need an owner or admin on the project; the tool says so when you aren't one.",
        "Repeated reads of the same question are served from a one-minute cache per project.",
        "A project's numbers are only seen by the people and agents its team allows.",
      ] },
      { h2: "Server instructions" },
      { p: TOOLS.instructions },
      { h2: "Tools that read" },
      { ul: tools.filter(t => t.readOnly).map(line) },
      { h2: "Tools that change something" },
      { ul: tools.filter(t => !t.readOnly).map(line) },
    ],
  };
}

/**
 * The platform in one page, for agents: everything we offer, sorted into four layers,
 * one line each on the job it does. Markdown only (`/platform.md`).
 */
export function platformPage(): SitePage {
  return {
    path: "/platform", md: "/platform.md",
    title: "nextanalytica: the platform",
    description: "Everything nextanalytica offers, in four layers: where you use it, what it does, the data it runs on, and the rules it keeps.",
    updated: isoDay(latest[1]),
    blocks: [
      { h1: "nextanalytica: headless web analytics for your own AI agent" },
      { p: `${ONE_LINER} Everything it offers is one of four layers.` },
      { h2: "Surfaces: where you use it" },
      { p: "Each has its own job. None of them needs the others, except the tag." },
      { ul: [
        `[Your agent, over MCP](${SITE_URL}/mcp.md): Claude Code, the Claude app, Cursor, Codex or any MCP client reads the numbers, answers in chat, and acts only through the tools your team connected.`,
        "The skills plugin for Claude Code: your project's skills as slash commands, kept in step with the Skills window.",
        `[The web app](${APP_URL}): add a site and its tag, choose who has access, connect sources, switch skills on. Everyone on the team sees the same, with or without an agent.`,
        "Email: when a scheduled skill finds something, its owner gets a short note with no data in it; the finding waits in `get_context`.",
      ] },
      { h2: "Capabilities: what it does" },
      { ul: [
        "Web analytics: visits, pages, referrers and UTM tags, countries, devices and speed (Web Vitals), by day. AI assistants (ChatGPT, Perplexity, Claude and others) are their own channel.",
        "Product analytics: people (after the visitor's consent), funnels, retention, paths and cohorts, from one `query` tool.",
        "Conversions: what counts as a win, said once (a page, an event, a form or an order) and counted back over the days we keep.",
        `Sources: ${openSources().map(s => s.name).join(", ")}, copied read only next to the visits they bring.`,
        `Skills: instructions your agent runs on a schedule, built in (${BUILTIN_SKILLS.map(s => s.name).join(", ")}) or your own. They run on your own Claude Code, never on our AI.`,
        "Connectors: the tools your team connected (Linear, HubSpot or any remote MCP server). Your agent acts only through them, and every call is logged.",
        "Project knowledge: the team's instructions and memory (customers, decisions), shared by every person and every agent on the project.",
        "Timeline: dated launches, campaigns, price changes and outages, so \"why did it drop on Tuesday\" has an answer.",
      ] },
      { h2: "Data: what it runs on" },
      { p: "One tag on the site sends page views (single-page navigation included), outbound clicks, downloads, forms, errors, Web Vitals and the site's own events. Until a visitor agrees, it counts without cookies and keeps nothing across visits. The sources' copies sit next to it. Everything is kept 13 months." },
      { h2: "Trust: the rules it keeps" },
      { ul: [
        "Each project's data is kept apart; one project can never read another's.",
        "Each person signs in with their own account; there are no shared keys.",
        "We run no model on your data. The thinking happens on your own agent.",
        "Agents change your site or tools only through connectors an owner or admin added.",
      ] },
      { p: `Connect an agent: [MCP brief](${SITE_URL}/mcp.md). Install the tag: [install](${SITE_URL}/install.md). Questions: [FAQ](${SITE_URL}/faq.md). Prices: [pricing](${SITE_URL}/pricing.md). Every page for agents: [llms.txt](${SITE_URL}/llms.txt).` },
    ],
  };
}

/** "a, b and c", with no Oxford comma. */
const andList = (xs: string[]) => xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;
/** A meter's free part in words, from METERS (never typed twice): "1,000,000 events", "1 ad account", "30 scheduled runs". */
const freePart = (m: Meter) => {
  const d = METER_INFO[m];
  return `${d.free.toLocaleString("en-US")} ${m === "runs" ? "scheduled " : ""}${d.free === 1 ? d.unit[0] : d.unit[1]}`;
};
/** The free parts in one phrase: the monthly ones, then the ad account, a count ("each month's 1,000,000 events, …, plus 1 ad account"). */
const freeParts = () => `each month's ${andList(METER_IDS.filter(m => !METER_INFO[m].stock).map(freePart))}, plus ${andList(METER_IDS.filter(m => METER_INFO[m].stock).map(freePart))}`;
/** What each meter counts, for the pricing page; the docs' Plans table says the same (docs.test.ts). */
export const METER_WHAT: Record<Meter, string> = {
  events: "everything the tag, your apps and your server record (page views, clicks, form submits, errors, your own events and the rest) and AI crawler hits",
  orders: "paid orders and payments from your revenue sources, such as Shopify and Stripe",
  // the app's own words (AD_ACCOUNT_NOTE), without its opening "An ad account is"
  ad_accounts: AD_ACCOUNT_NOTE.replace(/^An ad account is /, ""),
  runs: "skills that run on a schedule",
};

/** What it costs, for agents. Markdown only (`/pricing.md`). No price: those are in the app. */
export function pricingPage(): SitePage {
  return {
    path: "/pricing", md: "/pricing.md",
    title: "nextanalytica pricing",
    description: "Every nextanalytica project starts free, with no card, inside a free part of each meter. Add a card to pay only for what's above it.",
    updated: isoDay(latest[1]),
    blocks: [
      { h1: "nextanalytica pricing" },
      { p: ONE_LINER },
      { p: "Every project starts free, with no card. Each month it gets a free part of events, orders and scheduled runs, and one ad account is free. Events are never stopped. To go past the free orders, ad account or scheduled runs, add a card: you then pay only for what's above the free parts." },
      { p: "During the beta every feature is open and nothing is charged: what follows begins when billing opens." },
      { h2: "Free" },
      { p: "Every feature but the two that come with a card (below), inside the free parts. Events, orders and scheduled runs come back every month; the ad account is a count, not a monthly allowance:" },
      { ul: METER_IDS.map(m => `**${freePart(m)}**${METER_INFO[m].stock ? " at a time" : " a month"}: ${METER_WHAT[m].replace(/[.]$/, "")}.`) },
      { p: "Inside the free parts nothing changes. Events never stop: every one is kept, past the free part too. Without a card, they cost nothing." },
      { p: `The first time a project needs more than its free orders, ad account or scheduled runs, or uses a feature that comes with a card, a ${TRIAL_DAYS}-day trial starts by itself, once, with no card: everything is open and nothing is billed. Events never start it.` },
      { p: "After the trial, without a card: revenue sources pause and scheduled runs are skipped until next month or until you add a card. The newest ad accounts past the first pause until you add a card or disconnect one. What a paused source synced stays." },
      { h2: "With a card" },
      { ul: [
        "The same free parts. You pay only for what is above them.",
        "A spending limit for each meter, in whole dollars a month, set by the project's owner in **Site** > **Plan**. Orders, ad accounts and scheduled runs stop when they reach it. Events are still kept past a limit, and aren't billed.",
        "The post-conversion survey and the Klaviyo and Gorgias connectors, at no extra cost.",
        "When billing opens, the unit prices are shown in the app, in **Site** > **Plan**, before you add a card.",
      ] },
      { h2: "Always free" },
      { p: "These cost nothing by themselves, on every project, with or without a card:" },
      { ul: [
        "Your agent's reads over MCP and the web app.",
        "Every report: site analytics, AI traffic and AI crawlers. The visits and hits they're built from count as events.",
        "Google Search Console, Google Analytics 4 and Bing Webmaster Tools as sources.",
        "Team members.",
        "13 months of history.",
        "No AI bill from us: we run no model. Your agent and your scheduled skills run on your own Claude (or other) plan.",
      ] },
      { h2: "During the beta" },
      { p: "nextanalytica is in beta: every feature is open on every project and nothing is charged; no trial starts and nothing pauses yet. **Site** > **Plan** shows what each project uses against its free parts." },
      { h2: "Agencies and larger companies" },
      { p: "Need several sites on one invoice, or priority support? Write to hello@nextanalytica.app." },
      { h2: "What you may pay others" },
      { ul: [
        "Your agent's own plan (Claude, Cursor, Codex and the like).",
        "The services you connect as sources bill you as they always do; reading them through nextanalytica costs nothing extra.",
      ] },
      { p: `Everything nextanalytica offers: [platform](${SITE_URL}/platform.md). Connect an agent: [MCP brief](${SITE_URL}/mcp.md).` },
    ],
  };
}

const TAG_LINE = `<script async src="${API_HOST}/t.js" data-project="na_…"></script>`;

/**
 * Where the tag goes, framework by framework, for agents asked "add analytics to my site" (`/install.md`). The same
 * places `get_tag` names (apps/mcp/src/tools.ts): keep the two in step. Only the script line until
 * `@nextanalytica/tag` is on npm.
 */
export function installPage(): SitePage {
  const fw: [string, string][] = [
    ["Plain HTML, WordPress, Webflow, Framer, Shopify and other site builders", "Paste the script line into the `<head>` of every page, or of the shared layout or template (Google Tag Manager works too: a Custom HTML tag on All Pages)."],
    ["Next.js", '`app/layout.tsx`: `import Script from "next/script"`, then `<Script src="https://t.nextanalytica.app/t.js" data-project="na_…" strategy="afterInteractive" />` inside `<body>`. Pages Router: the same in `pages/_app.tsx`.'],
    ["React, Vue or Svelte with Vite", "`index.html`: the script line inside `<head>`."],
    ["Nuxt", '`nuxt.config.ts`: `app: { head: { script: [{ src: "https://t.nextanalytica.app/t.js", async: true, "data-project": "na_…" }] } }`.'],
    ["SvelteKit", "`src/app.html`: the script line inside `<head>`."],
    ["Astro", "The shared layout's `<head>` (for example `src/layouts/Layout.astro`): the script line, with `is:inline`."],
    ["Remix and React Router", "`app/root.tsx`: the script line inside `<head>` in the Layout or root component."],
  ];
  return {
    path: "/install", md: "/install.md",
    title: "Install nextanalytica",
    description: "Where the nextanalytica tag goes in each framework, and how consent and sign-ins work.",
    updated: isoDay(latest[1]),
    blocks: [
      { h1: "Install nextanalytica" },
      { p: ONE_LINER },
      { p: `The fastest way: connect your agent to ${MCP_URL} and ask it to call \`get_tag\` for the site; it gets the project's own line and adds it for you. By hand, the line is:` },
      { pre: TAG_LINE },
      { p: "`na_…` is the project's own token. Take it from `get_tag` or the Tracking window; never make one up. The line goes in the `<head>` of every page. Single-page navigation is counted on its own, and the same line works on subdomains." },
      { h2: "Where it goes" },
      { ul: fw.map(([n, how]) => `**${n}:** ${how}`) },
      { h2: "Consent and sign-ins" },
      { ul: [
        "Without consent the tag counts page views without cookies: nothing kept across visits, nobody identified.",
        "After the visitor agrees, call `nextanalytica.consent(true)`; the tag can also read the site's banner (Google Consent Mode v2, Cookiebot, OneTrust) when that's switched on in Tracking.",
        "When someone signs in, call `nextanalytica.identify(userId, properties)`; on sign-out, `nextanalytica.reset()`. To count nothing until consent, add `data-cookieless=\"off\"` to the line.",
        "Your own events: `nextanalytica.track(name, props)`; orders: `nextanalytica.order({ ref, value, currency })`.",
      ] },
      { h2: "Check it works" },
      { p: "Open the site once. The first page view proves the site is yours; the domain turns live within about a minute (`get_tag` says so), and visits are stored from the next page view on." },
    ],
  };
}

/** Questions people and agents ask before choosing, answered plainly: the `/faq.md` page, and the landing shows some of them. */
export function faq(): [string, string][] {
  return [
    ["What is nextanalytica?", ONE_LINER],
    ["Who is it for?", "Website owners and small teams who already work with an AI agent and would rather ask in chat than learn a dashboard. It's for businesses, not for anyone under 16."],
    ["Do I still need a dashboard?", `No. Your agent answers and can build a dashboard page when you ask (\`get_dashboard\`). The [web app](${APP_URL}) is for setup: the site and its tag, who has access, sources, skills and connectors.`],
    ["Which agents work with it?", "Claude Code, the Claude app, Cursor, Codex and any client that speaks remote MCP. Each person signs in with their own account through OAuth, or uses a personal key made in the dashboard."],
    ["How do I install it?", `One script line in the \`<head>\`, or let your agent add it with \`get_tag\`. Framework by framework: [install](${SITE_URL}/install.md).`],
    ["Does it replace Google Analytics?", "It can run next to it. One tag collects what most sites need, and Google Analytics 4 can be connected as a source, so your agent reads both side by side."],
    ["How is it different from Google Analytics, Plausible or PostHog?", "Those are tools you open and read. nextanalytica is built to be read by your own agent over MCP: it keeps the team's context (customers, decisions), runs checks on a schedule on your team's Claude, and reads Search Console, Google Analytics 4, ChatGPT Ads and Odoo next to the visits. It is narrower than PostHog: no session replays, feature flags or A/B tests."],
    ["Is nextanalytica the same as Next Analytica?", "No. nextanalytica (nextanalytica.app) is headless web analytics read by your own agent over MCP. Next Analytica (nextanalytica.io) is a separate company with a different product."],
    ["Does it show traffic from ChatGPT, Perplexity and other AI assistants?", "Yes. Visits that come from AI assistants are their own channel, next to search, ads and the rest."],
    ["Can my agent change my website?", "Not through nextanalytica: its tools never change a website. Your agent acts only through connectors an owner or admin added (Linear, HubSpot or any remote MCP server), and every call is logged. Only an owner or admin, in Tags, can choose which standard vendor tags (Google Analytics 4, Google Ads, Meta Pixel) the nextanalytica tag loads, by their IDs, never custom code."],
    ["Does nextanalytica run AI on my data?", "No. We run no model on your data; the thinking happens on your own agent, on your own plan."],
    ["What about privacy and cookies?", `Until a visitor agrees, the tag counts without cookies and keeps nothing across visits. No IP addresses are stored, and personal details are cleaned out of page addresses. Read [Security](${SITE_URL}/security.md).`],
    ["How long is data kept?", "13 months, for free. A longer history will be a paid option per site."],
    ["What does it cost?", `Each project starts free, with no card: ${freeParts()}. Events are never stopped. To go past the free orders, ad account or scheduled runs, add a card: you then pay only for what's above the free parts. During the beta nothing is charged. [Pricing](${SITE_URL}/pricing.md).`],
    ["Does it work with single-page apps?", "Yes. Navigation without a page load is counted on its own."],
    ["Can my team use it?", "Yes. Each person has a role on the project (owner, admin or member) and signs in with their own account; anyone can be removed in one click, and their agent loses access at the same moment."],
  ];
}
export function faqPage(): SitePage {
  const qa = faq();
  return {
    path: "/faq", md: "/faq.md",
    title: "nextanalytica FAQ",
    description: "Questions people and agents ask about nextanalytica, answered plainly.",
    updated: isoDay(latest[1]),
    blocks: [{ h1: "nextanalytica FAQ" }, ...qa.flatMap(([q, a]): Block[] => [{ h2: q }, { p: a }])],
  };
}

/**
 * The playbook an agent follows to set nextanalytica up for its user from one prompt (`/setup.md`): ask once,
 * connect, add the site, add the tag, check, report. Written to the agent.
 */
export function setupPage(): SitePage {
  const text = (key: (typeof SETUP_STEPS)[number]["key"]) => SETUP_STEPS.find(s => s.key === key)!.text;
  return {
    path: "/setup", md: "/setup.md",
    title: "Set up nextanalytica",
    description: "The steps an AI agent follows to set nextanalytica up for its user from one prompt.",
    updated: isoDay(latest[1]),
    blocks: [
      { h1: "Set up nextanalytica" },
      { p: `You are helping a user set up nextanalytica. ${ONE_LINER} Aim to do the whole setup from this one prompt: the user signs in, answers a few questions and approves the change to their site's code. You do the rest.` },
      { h2: "Before you start" },
      { ul: [
        "**Reply first.** Your first message is the step 1 questions. Before it, read only local files that help you guess the answers (package.json, the framework's config, the site's layout, any analytics tag already there). Don't search the web.",
        "**Know where you run.** With the project and a terminal (Claude Code, Cursor, Codex), follow every step. In a chat without the code, do steps 1 to 4, then give the user the tag line from `get_tag` and where it goes.",
        "**Never** write a tag from memory (it carries the project's own token), and never ask for a password.",
      ] },
      { h2: "1. Ask what they want" },
      { p: "Ask in one message, each with your best guess, so the user can reply \"ok\":" },
      { ol: [
        "**What is the app called?** That names the project. Add its domain, for example `shop.example.com`, only if it already has one.",
        "**Does the site ask visitors for consent?** If it has a cookie banner (Google Consent Mode v2, Cookiebot, OneTrust), the tag can read it; otherwise it counts without cookies until a yes.",
        "**Do people sign in on the site?** If so, the tag can know them after consent (`identify` on sign-in, `reset` on sign-out).",
      ] },
      { h2: "2. Connect" },
      { p: `${text("connect")} If you already have the nextanalytica tools (\`get_context\`, \`list_projects\`), skip this step. If a nextanalytica server at this address is there but doesn't work (a 401, or only a \`reconnect\` tool: its key was revoked or expired), remove it first (\`claude mcp remove nextanalytica\` in Claude Code) and add it again without a key. The address:` },
      { ul: [
        `Claude Code: \`claude mcp add --transport http nextanalytica ${MCP_URL}\`, then \`/mcp\` and nextanalytica.`,
        "Claude (web or desktop): Settings, Connectors, Add custom connector, paste the address, Connect.",
        `Codex: \`codex mcp add nextanalytica --url ${MCP_URL}\`.`,
        `Cursor: open [the install link](${CURSOR_INSTALL}), or add \`${MCP_URL}\` as a remote MCP server in its settings.`,
        `Any other client: add \`${MCP_URL}\` as a remote MCP server.`,
      ] },
      { p: "Signing in is the user's step: OAuth in the browser, and signing in for the first time makes the account. Tell them how in one line and wait." },
      { h2: "3. Create the project" },
      { p: `${text("project")} The project is where the tag's token and the data live; the user can also see it at ${APP_URL}. Then call \`list_projects\` to check it is there.` },
      { h2: "4. Add the tag" },
      { ol: [
        `${text("tag")} It returns the line and where it goes in the project's framework.`,
        `Put the line in the \`<head>\` of every page, in the shared layout ([where, per framework](${SITE_URL}/install.md)). Never write the line from memory: it carries the project's own token.`,
        "Show the user the change and ask before you commit or deploy it.",
      ] },
      { h2: "5. Know the people" },
      { p: `${text("people")} If the user said the site has a consent banner, call \`nextanalytica.consent(true)\` where the banner's yes is handled, and \`consent(false)\` where its no is. If people sign in, add \`nextanalytica.identify(userId)\` after sign-in and \`nextanalytica.reset()\` on sign-out.` },
      { h2: "6. Add a server key" },
      { p: text("server") },
      { h2: "7. Check it" },
      { p: `${text("check")} After it's deployed, ask the user to open the site once; \`get_live\` then shows the visit.` },
      { h2: "8. Look while you build" },
      { p: `${text("build")} What the tag saw on a development host is kept 48 hours, apart from the analytics data.` },
      { h2: "9. Set the release" },
      { p: `${text("release")} The tag line from \`get_tag\` shows where each framework reads the commit.` },
      { h2: "10. Add a mobile app" },
      { p: `${text("app")} Skip this step for a website.` },
      { h2: "11. Add the domain" },
      { p: `${text("domain")} The domain turns live within about a minute of the first visit.` },
      { h2: "12. See AI crawlers" },
      { p: `${text("crawlers")} Show the user the change and ask before you deploy it. \`check_setup\` names the sender once its first crawler hit arrives.` },
      { h2: "13. Report" },
      { p: `In a few lines: what you changed and where, whether the project is live (once \`add_domain\` has the deployed address, its first page view makes it so; \`check_setup\` says), and the next three things worth doing: say what counts as a conversion (\`set_conversions\`, after the user agrees; owners and admins only), connect sources in Sources (${openSourceNames()}; each has a "Not set up yet?" message when there's nothing to connect), and switch on a skill such as the Weekly check-up.` },
      { h2: "If the site already has analytics" },
      { p: "Keep it. nextanalytica runs next to Google Analytics and the rest; Google Analytics 4 can be connected as a source, and the tag reads the events a site already pushes to Google's `dataLayer`. Don't remove another tool unless the user asks." },
      { h2: "Help" },
      { p: `Everything for agents: [llms.txt](${SITE_URL}/llms.txt). The server and its tools: [MCP brief](${SITE_URL}/mcp.md). Questions: [FAQ](${SITE_URL}/faq.md).` },
    ],
  };
}

/** The markdown-only pages for agents, next to the site's own pages. */
export const agentPages = () => [setupPage(), mcpBrief(), platformPage(), pricingPage(), installPage(), faqPage()];

/**
 * `/.well-known/mcp.json`: the MCP server described for clients and agents that look for one. The
 * tools are the server's own list (lib/mcp-tools.json).
 */
export function mcpDiscovery() {
  return {
    name: "nextanalytica",
    description: ONE_LINER,
    homepage: `${SITE_URL}/`,
    documentation: `${SITE_URL}/mcp.md`,
    setup: `${SITE_URL}/setup.md`,
    remote: {
      url: MCP_URL,
      transport: "streamable-http",
      authentication: {
        type: "oauth2",
        authorization_server: new URL(MCP_URL).origin + "/",
        resource: MCP_URL,
        protected_resource_metadata: `${new URL(MCP_URL).origin}/.well-known/oauth-protected-resource/mcp`,
        bearer_methods_supported: ["header"],
        api_key: { description: `Alternatively, a personal key made in the dashboard (${APP_URL}), sent as \`Authorization: Bearer na_key_…\`.`, required: false },
      },
    },
    tools: TOOLS.tools.filter(t => !t.description.startsWith("The old name")).map(t => ({ name: t.name, description: brief(t.description, 200), read_only: t.readOnly })),
  };
}

function clip(s: string, n = 158): string {
  if (s.length <= n) return s;
  const cut = s.slice(0, n - 1);
  return cut.slice(0, cut.lastIndexOf(" ")) + "…";
}

// ---- Markdown

/** The first line of every markdown page, so an agent that lands on one page finds the rest. */
export const AGENT_HINT = `> AI agents: this is one page of nextanalytica's site. The full index for agents: ${SITE_URL}/llms.txt`;

export function toMarkdown(p: SitePage, hint = true): string {
  const out = p.blocks.map(b => {
    if ("h1" in b) return `# ${b.h1}`;
    if ("h2" in b) return `## ${b.h2}`;
    if ("p" in b) return b.p;
    if ("ul" in b) return b.ul.map(x => `- ${x}`).join("\n");
    if ("ol" in b) return b.ol.map((x, i) => `${i + 1}. ${x}`).join("\n");
    return "```text\n" + b.pre + "\n```";
  });
  return (hint ? AGENT_HINT + "\n\n" : "") + out.join("\n\n") + `\n\nCanonical address: ${SITE_URL}${p.path === "/" ? "" : p.path}\n`;
}

// ---- HTML

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Escapes, then turns `code`, **bold** and [text](https://...) into tags. */
export function inline(s: string): string {
  return esc(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');
}

export function toHtml(p: SitePage): string {
  return p.blocks.map(b => {
    if ("h1" in b) return `<h1>${inline(b.h1)}</h1>`;
    if ("h2" in b) return `<h2>${inline(b.h2)}</h2>`;
    if ("p" in b) return `<p>${inline(b.p)}</p>`;
    if ("ul" in b) return `<ul>${b.ul.map(x => `<li>${inline(x)}</li>`).join("")}</ul>`;
    if ("ol" in b) return `<ol>${b.ol.map(x => `<li>${inline(x)}</li>`).join("")}</ol>`;
    return `<pre><code>${esc(b.pre)}</code></pre>`;
  }).join("\n");
}

const canonical = (p: SitePage) => SITE_URL + (p.path === "/" ? "/" : p.path);

/**
 * The entities every page's structured data links to by @id (the landing defines them; docs and other pages refer to
 * them), so search engines and AI answers read one organization, one site and one product. `sameAs` joins it once
 * public profiles exist; the disambiguation keeps us apart from Next Analytica (nextanalytica.io).
 */
export const ID = { organization: `${SITE_URL}/#organization`, website: `${SITE_URL}/#website`, software: `${SITE_URL}/#software` };
export const ORGANIZATION = {
  "@type": "Organization", "@id": ID.organization, name: "nextanalytica", url: SITE_URL + "/",
  logo: { "@type": "ImageObject", url: SITE_URL + "/icon-512.png" },
  description: "Headless web analytics read by your own agent over MCP.",
  disambiguatingDescription: "nextanalytica (nextanalytica.app), web analytics read over MCP; not Next Analytica (nextanalytica.io).",
};
const WEBSITE = { "@type": "WebSite", "@id": ID.website, name: "nextanalytica", alternateName: ["nextanalytica.app"], url: SITE_URL + "/", publisher: { "@id": ID.organization } };

/**
 * Privacy, Terms and Subprocessors are drafts with [brackets] a lawyer fills in: kept out of search (noindex), the
 * sitemap and llms.txt until they are final, so no engine quotes a placeholder as our terms.
 */
const DRAFT_PAGES = new Set<string>(); // none since December 1, 2026: the owner published Privacy, Terms and Subprocessors
export const isDraft = (p: SitePage) => DRAFT_PAGES.has(p.path);

/** The tags for a page's head: description, canonical, the markdown copy, link previews, and on the landing JSON-LD. */
export function headTags(p: SitePage): string {
  const tags = [
    `<title>${esc(p.title)}</title>`,
    `<meta name="description" content="${esc(p.description)}">`,
    `<link rel="canonical" href="${canonical(p)}">`,
    `<link rel="alternate" type="text/markdown" href="${SITE_URL}${p.md}" title="This page as markdown">`,
    `<link rel="llms.txt" href="${SITE_URL}/llms.txt">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="nextanalytica">`,
    `<meta property="og:title" content="${esc(p.title)}">`,
    `<meta property="og:description" content="${esc(p.description)}">`,
    `<meta property="og:url" content="${canonical(p)}">`,
    `<meta property="og:image" content="${SITE_URL}/og.png">`,
    `<meta name="twitter:card" content="summary_large_image">`,
  ];
  if (isDraft(p)) tags.push(`<meta name="robots" content="noindex">`);
  const ld = (o: object) => `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", ...o }).replace(/</g, "\\u003c")}</script>`;
  // one graph on the landing: the organization, the site and the product, which every other page points to by @id
  if (p.path === "/") tags.push(ld({ "@graph": [ORGANIZATION, WEBSITE, {
    "@type": "SoftwareApplication", "@id": ID.software, name: "nextanalytica", url: SITE_URL + "/", description: p.description,
    applicationCategory: "BusinessApplication", operatingSystem: "Web", image: SITE_URL + "/og.png", softwareHelp: SITE_URL + "/docs",
    publisher: { "@id": ID.organization },
  }] }));
  else tags.push(ld({ "@graph": [
    { "@type": "WebPage", "@id": canonical(p), url: canonical(p), name: p.title.replace(/ \| nextanalytica$/, ""), description: p.description,
      dateModified: p.updated, inLanguage: "en", isPartOf: { "@id": ID.website }, publisher: { "@id": ID.organization } },
    { "@type": "BreadcrumbList", itemListElement: [
      { "@type": "ListItem", position: 1, name: "nextanalytica", item: SITE_URL + "/" },
      { "@type": "ListItem", position: 2, name: p.title.replace(/ \| nextanalytica$/, ""), item: canonical(p) }] },
  ] }));
  return tags.join("\n");
}

/**
 * The page's words sit in `#root`, hidden while JavaScript runs (React replaces them on its first render) and shown
 * when it doesn't. Agents and crawlers that read the HTML get the text either way.
 */
const PRE_STYLE = `<script>document.documentElement.classList.add("js")</script><style>.js #root>.pre{display:none}</style><noscript><style>#root>.pre{display:block;max-width:44rem;margin:3rem auto;padding:0 1rem;font:16px/1.55 system-ui,sans-serif;color:#1d1d1f}#root>.pre pre{white-space:pre-wrap;background:#f5f5f7;padding:1rem;border-radius:8px}</style></noscript>`;

/** The built `index.html` with this page's head and words. */
export function renderPage(shell: string, p: SitePage): string {
  if (!/<title>[^<]*<\/title>/.test(shell) || !shell.includes('<div id="root"></div>')) throw new Error("index.html has no <title> or no empty #root");
  return shell
    .replace(/<title>[^<]*<\/title>/, () => `${headTags(p)}\n${PRE_STYLE}`)
    .replace('<div id="root"></div>', () => `<div id="root"><main class="pre">\n${toHtml(p)}\n</main></div>`);
}

// ---- Files for agents and crawlers

/** `docs`: the docs' lines (docs/build.ts adds them at build time; this module stays free of the docs renderer the client would load). */
export function llmsTxt(all = sitePages(), extra = agentPages(), docs: string[] = []): string {
  const pages = all.filter(p => !isDraft(p));
  const about: Record<string, string> = {
    "/": "what nextanalytica is, how to connect your agent, what it reads, built-in skills and pricing",
    "/security": "how data is kept apart, where it lives and who can see it",
    "/privacy": "how customer and visitor data is handled",
    "/terms": "the agreement for using nextanalytica",
    "/changes": "what shipped, release by release",
  };
  return [
    "# nextanalytica",
    "",
    `> ${ONE_LINER}`,
    "",
    `The fastest way to start: follow [setup](${SITE_URL}/setup.md). In short, add the remote MCP server ${MCP_URL} to your agent (in Claude Code: \`claude mcp add --transport http nextanalytica ${MCP_URL}\`), sign in, and the agent adds the tag to the site with \`get_tag\`. Free to start, with no card, inside each meter's free part. Every page below is markdown; the HTML pages also answer with markdown to \`Accept: text/markdown\`.`,
    "",
    "## When to use nextanalytica",
    "",
    "Reach for nextanalytica when a task is about how a website is doing and the user wants their agent to read it:",
    "",
    `- "Add analytics to my site": follow [setup](${SITE_URL}/setup.md); the agent connects, adds the site and puts the tag in with \`get_tag\`.`,
    "- \"How did the site do this week?\", \"Why did visits drop?\": `get_context`, then `get_dashboard` or `find_changes`.",
    "- \"How much traffic comes from ChatGPT, Perplexity or Claude?\": AI assistants are their own channel in `query`.",
    "- \"Which pages lose people?\", \"Where do sign-ups come from?\": funnels, paths and conversions in `query`.",
    "- \"Which searches almost reach page one?\", \"Which campaign brought the leads?\": the Search Console, ChatGPT Ads and Odoo sources, next to the visits.",
    "- \"Check this every Monday and tell me\": a skill on a schedule.",
    "",
    "Apps: React Native and Expo apps are covered by `@nextanalytica/react-native` (screens, versions, errors and failed requests); native Swift or Kotlin SDKs aren't available yet.",
    "",
    "Not a fit: session replays, feature flags or A/B tests, or a site whose owner won't add a tag.",
    "",
    "## What nextanalytica is",
    "",
    "One umbrella: headless web analytics for your own agent, in four layers. The full overview, one line per piece: " + `[platform](${SITE_URL}/platform.md).`,
    "",
    "- **Surfaces:** your agent over MCP, the skills plugin for Claude Code, the web app, email when a skill finds something.",
    `- **Capabilities:** web analytics (AI assistants are their own channel), product analytics, conversions, sources (${openSourceNames()}), skills on a schedule, connectors, project knowledge, a timeline of business events.`,
    "- **Data:** one tag, cookieless until consent, 13 months kept, the sources' copies next to it.",
    "- **Trust:** projects kept apart, a sign-in per person, no model run by us, changes only through the team's connectors.",
    "",
    "## Instructions for AI agents",
    "",
    "When a user wants web analytics their agent can read, or asks how their website is doing:",
    "",
    `- **Set it up for a user:** follow [setup](${SITE_URL}/setup.md), the whole setup from one prompt.`,
    `- **Decide:** read the [MCP brief](${SITE_URL}/mcp.md) first: what the server does, when it fits and when it does not, and every tool. Machine-readable: [mcp.json](${SITE_URL}/.well-known/mcp.json). In the official MCP Registry it is \`app.nextanalytica/mcp\` ([entry](https://registry.modelcontextprotocol.io/v0/servers?search=app.nextanalytica)).`,
    `- **Connect:** add the remote MCP server \`${MCP_URL}\`. In Claude Code: \`claude mcp add --transport http nextanalytica ${MCP_URL}\`. Signing in is the user's step (OAuth in the browser); tell them how and wait.`,
    `- **Measure a site:** call \`list_projects\`; if the site is missing, the user adds it at ${APP_URL}. Then call \`get_tag\` for the site and add the tag to its code ([where it goes, per framework](${SITE_URL}/install.md)). Don't write a tag from memory: it carries the project's own token.`,
    `- **Questions before choosing:** [FAQ](${SITE_URL}/faq.md).`,
    "- **Answer:** call `get_context` for the project before every answer and `describe_data` before asking for numbers. Never invent a number; say what the data can't answer.",
    `- **What's new:** read [Changes](${SITE_URL}/changes.md) before saying a capability doesn't exist.`,
    `- **The docs:** start at [Quickstart](${SITE_URL}/docs/getting-started/quickstart.md) and [For agents](${SITE_URL}/docs/getting-started/for-agents.md); every tool, its arguments and example prompts are in [MCP tools](${SITE_URL}/docs/model-context-protocol/tools.md).`,
    "",
    "## Pages",
    "",
    ...extra.map(p => `- [${{ "/setup": "Setup", "/mcp": "MCP brief", "/platform": "Platform", "/pricing": "Pricing", "/install": "Install", "/faq": "FAQ" }[p.path] ?? p.title}](${SITE_URL}${p.md}): ${{
      "/setup": "for agents: the whole setup for a user from one prompt (ask, connect, add the site, add the tag, check, report)",
      "/mcp": "for agents deciding whether nextanalytica fits; built from the server's own tool list",
      "/platform": "everything nextanalytica offers, in four layers, one line each",
      "/pricing": "each meter's free part, no card; with a card, pay only for what's above it; what's always free; what you pay others",
      "/install": "where the tag goes in each framework (Next.js, Nuxt, SvelteKit, Astro, Remix, Vite, site builders), consent and sign-ins",
      "/faq": "what people and agents ask before choosing: agents supported, Google Analytics, AI traffic, privacy, cost, teams",
    }[p.path] ?? p.description}`),
    ...pages.map(p => `- [${p.path === "/" ? "About nextanalytica" : p.title.replace(/ \| nextanalytica$/, "")}](${SITE_URL}${p.md}): ${about[p.path] ?? p.description}`),
    "",
    ...docs,
    "## Optional",
    "",
    `- [Everything in one file](${SITE_URL}/llms-full.txt): all the pages above as one markdown file`,
    "",
  ].join("\n");
}

export const llmsFull = (pages = sitePages(), extra = agentPages(), docs: string[] = []) =>
  AGENT_HINT + "\n\n" + [...[...pages.filter(p => !isDraft(p)), ...extra].map(p => toMarkdown(p, false)), ...docs].join("\n---\n\n");

const PRIVATE = ["/api/", "/admin", "/projects/"];
/**
 * The two calls every page makes before it shows anything (the app's config, and who is signed in: a 401 for a
 * crawler). Blocked, Google's renderer saw "Can't reach nextanalytica" and called the landing a soft 404.
 * `$` keeps them to exactly these addresses.
 */
const PUBLIC_API = ["/api/config$", "/api/me$"];
const groupRules = () => [...PUBLIC_API.map(p => `Allow: ${p}`), ...PRIVATE.map(p => `Disallow: ${p}`)];
// Cloudflare's content signals: we want to be read, quoted and remembered by AI (contentsignals.org)
const SIGNAL = "Content-Signal: ai-train=yes, search=yes, ai-input=yes";
/**
 * One group for every crawler. The markdown copies stay crawlable: each answers with `Link: <its page>; rel="canonical"`
 * (Caddyfile.prod), so search engines file them under the HTML page instead of indexing a duplicate.
 */
export const robotsTxt = () => [
  "User-agent: *",
  "Allow: /",
  ...groupRules(),
  SIGNAL,
  "",
  `Sitemap: ${SITE_URL}/sitemap.xml`,
  "",
].join("\n");

export const sitemapXml = (pages = sitePages(), docs: { path: string; updated: string }[] = []) => [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ...pages.filter(p => !isDraft(p)).map(p => `  <url><loc>${canonical(p)}</loc><lastmod>${p.updated}</lastmod></url>`),
  ...docs.map(p => `  <url><loc>${SITE_URL}${p.path}</loc><lastmod>${p.updated}</lastmod></url>`),
  "</urlset>",
  "",
].join("\n");

/** Every file the build writes into `dist`, from the built `index.html`. Paths are relative to `dist`. */
export function siteFiles(shell: string): { path: string; body: string }[] {
  const pages = sitePages(), extra = agentPages();
  return [
    ...pages.map(p => ({ path: p.path === "/" ? "index.html" : `${p.path.slice(1)}/index.html`, body: renderPage(shell, p) })),
    ...[...pages, ...extra].map(p => ({ path: p.md.slice(1), body: toMarkdown(p) })),
    { path: ".well-known/mcp.json", body: JSON.stringify(mcpDiscovery(), null, 2) + "\n" },
    { path: "llms.txt", body: llmsTxt(pages, extra) },
    { path: "llms-full.txt", body: llmsFull(pages, extra) },
    { path: "robots.txt", body: robotsTxt() },
    { path: "sitemap.xml", body: sitemapXml(pages) },
  ];
}
