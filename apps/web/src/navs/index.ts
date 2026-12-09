/**
 * The docs' navigation: one file for every sidebar. A page exists because
 * its file is under `contents/docs/` (or a generator writes it); it shows in the sidebar because it is listed here.
 * An item with no `url` is a divider row: the label of the group below it. `docsMenu`'s children are the top tabs.
 * A test fails when an item points at no page, or a page is in no item.
 */
import { PLAT } from "../lib/tag.ts";
import { platformIds, platformSlug } from "../docs/gen/platforms.ts";
import { alternativesFor, alternativesSlug, bestPages, vsFor, vsSlug } from "../docs/gen/competitors.ts";
import { ANSWERS, answerSlug } from "../docs/gen/answers.ts";
import { featureSpecs, featureSlug } from "../docs/gen/platform-features.ts";

export interface NavItem { name: string; url?: string; children?: NavItem[] }

const gettingStartedNav: NavItem[] = [
  { name: "Introduction", url: "/docs" },
  { name: "Quickstart", url: "/docs/getting-started/quickstart" },
  { name: "For agents", url: "/docs/getting-started/for-agents" },
  { name: "Projects and regions", url: "/docs/getting-started/projects-and-regions" },
  { name: "Weekly email", url: "/docs/getting-started/weekly-email" },
  { name: "Plans", url: "/docs/getting-started/plans" },
];

const trackingNav: NavItem[] = [
  { name: "What the tag collects", url: "/docs/tracking" },
  { name: "Installation", url: "/docs/tracking/installation", children: platformIds().map(id => ({ name: PLAT[id]!.nm, url: `/docs/${platformSlug(id)}`, ...(featureSpecs().some(f => f.platform === id) ? { children: featureSpecs().filter(f => f.platform === id).map(f => ({ name: f.name, url: `/docs/${featureSlug(f)}` })) } : {}) })) },
  { name: "WordPress and WooCommerce", url: "/docs/tracking/wordpress" },
  { name: "AI app builders", url: "/docs/tracking/ai-app-builders", children: [
    { name: "Lovable", url: "/docs/tracking/ai-app-builders/lovable" },
    { name: "Bolt", url: "/docs/tracking/ai-app-builders/bolt" },
    { name: "v0", url: "/docs/tracking/ai-app-builders/v0" },
    { name: "Replit", url: "/docs/tracking/ai-app-builders/replit" },
  ] },
  { name: "Cookieless counting and consent", url: "/docs/tracking/cookieless-and-consent", children: [
    { name: "Next.js", url: "/docs/tracking/nextjs-cookie-consent" },
    { name: "React", url: "/docs/tracking/react-cookie-consent" },
  ] },
  { name: "Custom events", url: "/docs/tracking/custom-events", children: [
    { name: "ChatGPT Ads conversions", url: "/docs/tracking/chatgpt-ads-conversion-tracking" },
    { name: "Post-conversion survey", url: "/docs/tracking/conversion-survey" },
  ] },
  { name: "Identify people", url: "/docs/tracking/identify-people" },
  { name: "Subdomains, domains and Safari", url: "/docs/tracking/cross-domain" },
  { name: "Events from Google's dataLayer", url: "/docs/tracking/datalayer" },
  { name: "Segment and RudderStack", url: "/docs/tracking/segment-and-rudderstack" },
  { name: "AI traffic analytics", url: "/docs/tracking/ai-traffic", children: [
    { name: "Traffic from ChatGPT", url: "/docs/tracking/chatgpt-traffic" },
  ] },
  { name: "AI crawlers", url: "/docs/tracking/ai-crawlers" },
  { name: "AI crawlers list", url: "/docs/tracking/ai-crawlers-list", children: [
    { name: "GPTBot", url: "/docs/tracking/bots/gptbot" },
    { name: "OAI-SearchBot", url: "/docs/tracking/bots/oai-searchbot" },
    { name: "ChatGPT-User", url: "/docs/tracking/bots/chatgpt-user" },
    { name: "ClaudeBot", url: "/docs/tracking/bots/claudebot" },
    { name: "Claude-SearchBot", url: "/docs/tracking/bots/claude-searchbot" },
    { name: "Claude-User", url: "/docs/tracking/bots/claude-user" },
    { name: "PerplexityBot", url: "/docs/tracking/bots/perplexitybot" },
    { name: "Perplexity-User", url: "/docs/tracking/bots/perplexity-user" },
    { name: "Meta's crawlers", url: "/docs/tracking/bots/meta-externalagent" },
    { name: "Meta-WebIndexer", url: "/docs/tracking/bots/meta-webindexer" },
    { name: "Meta-ExternalFetcher", url: "/docs/tracking/bots/meta-externalfetcher" },
    { name: "Amazonbot", url: "/docs/tracking/bots/amazonbot" },
    { name: "Amzn-SearchBot", url: "/docs/tracking/bots/amzn-searchbot" },
    { name: "Amzn-User", url: "/docs/tracking/bots/amzn-user" },
    { name: "Mistral's crawlers", url: "/docs/tracking/bots/mistralai" },
    { name: "MistralAI-User", url: "/docs/tracking/bots/mistralai-user" },
    { name: "CCBot", url: "/docs/tracking/bots/ccbot" },
    { name: "Bytespider", url: "/docs/tracking/bots/bytespider" },
    { name: "DuckAssistBot", url: "/docs/tracking/bots/duckassistbot" },
    { name: "Google-Extended", url: "/docs/tracking/bots/google-extended" },
    { name: "Applebot", url: "/docs/tracking/bots/applebot" },
    { name: "OAI-AdsBot", url: "/docs/tracking/bots/oai-adsbot" },
  ] },
  { name: "Web crawlers list", url: "/docs/tracking/crawlers-list", children: [
    { name: "Googlebot", url: "/docs/tracking/bots/googlebot" },
    { name: "Bingbot", url: "/docs/tracking/bots/bingbot" },
    { name: "YandexBot", url: "/docs/tracking/bots/yandexbot" },
    { name: "Baiduspider", url: "/docs/tracking/bots/baiduspider" },
    { name: "DuckDuckBot", url: "/docs/tracking/bots/duckduckbot" },
    { name: "GoogleOther", url: "/docs/tracking/bots/googleother" },
    { name: "Google-InspectionTool", url: "/docs/tracking/bots/google-inspectiontool" },
    { name: "AdsBot-Google", url: "/docs/tracking/bots/adsbot-google" },
    { name: "AhrefsBot", url: "/docs/tracking/bots/ahrefsbot" },
    { name: "SemrushBot", url: "/docs/tracking/bots/semrushbot" },
    { name: "MJ12bot", url: "/docs/tracking/bots/mj12bot" },
    { name: "DotBot", url: "/docs/tracking/bots/dotbot" },
    { name: "rogerbot", url: "/docs/tracking/bots/rogerbot" },
    { name: "DataForSeoBot", url: "/docs/tracking/bots/dataforseobot" },
    { name: "SiteCheckerBotCrawler", url: "/docs/tracking/bots/sitecheckerbotcrawler" },
    { name: "facebookexternalhit", url: "/docs/tracking/bots/facebookexternalhit" },
    { name: "Twitterbot", url: "/docs/tracking/bots/twitterbot" },
    { name: "Slackbot", url: "/docs/tracking/bots/slackbot" },
    { name: "Discordbot", url: "/docs/tracking/bots/discordbot" },
    { name: "UptimeRobot", url: "/docs/tracking/bots/uptimerobot" },
    { name: "Pingdom", url: "/docs/tracking/bots/pingdom" },
  ] },
  { name: "React Native and Expo", url: "/docs/tracking/react-native" },
];

const sourcesNav: NavItem[] = [
  { name: "Overview", url: "/docs/sources" },
  { name: "Google Search Console", url: "/docs/sources/gsc" },
  { name: "Google Analytics 4", url: "/docs/sources/ga4" },
  { name: "Bing Webmaster Tools", url: "/docs/sources/bing-webmaster" },
  { name: "ChatGPT Ads", url: "/docs/sources/chatgpt-ads" },
  { name: "Odoo", url: "/docs/sources/odoo" },
  { name: "Shopify", url: "/docs/sources/shopify" },
  { name: "Stripe", url: "/docs/sources/stripe" },
  { name: "Google Ads", url: "/docs/sources/gads" },
  { name: "Meta Ads", url: "/docs/sources/meta" },
];

const mcpNav: NavItem[] = [
  { name: "Overview", url: "/docs/model-context-protocol" },
  { name: "What is an analytics MCP server?", url: "/docs/model-context-protocol/analytics-mcp-server" },
  { name: "Remote vs local MCP servers", url: "/docs/model-context-protocol/remote-vs-local" },
  { name: "MCP servers for Claude", url: "/docs/model-context-protocol/claude-mcp-servers" },
  { name: "Let your agent set it up", url: "/docs/model-context-protocol/agent-setup" },
  { name: "Check your work", url: "/docs/model-context-protocol/check-your-work" },
  { name: "Use cases", url: "/docs/model-context-protocol/use-cases" },
  { name: "MCP tools reference", url: "/docs/model-context-protocol/tools" },
  { name: "FAQ and advanced setup", url: "/docs/model-context-protocol/faq" },
  { name: "Agent keys and OAuth", url: "/docs/model-context-protocol/agent-keys" },
  { name: "Team access", url: "/docs/model-context-protocol/team-access" },
  { name: "Agent steering", url: "/docs/model-context-protocol/steering" },
  { name: "Code editors" },
  { name: "Claude Code", url: "/docs/model-context-protocol/claude-code" },
  { name: "Claude app", url: "/docs/model-context-protocol/claude-desktop" },
  { name: "Codex", url: "/docs/model-context-protocol/codex" },
  { name: "Cursor", url: "/docs/model-context-protocol/cursor" },
  { name: "VS Code", url: "/docs/model-context-protocol/vscode" },
  { name: "Windsurf", url: "/docs/model-context-protocol/windsurf" },
  { name: "Zed", url: "/docs/model-context-protocol/zed" },
  { name: "Any MCP client", url: "/docs/model-context-protocol/other-clients" },
];

const skillsNav: NavItem[] = [
  { name: "Overview", url: "/docs/skills" },
  { name: "Setup" },
  { name: "Run on a schedule", url: "/docs/skills/setup" },
  { name: "Weekly website report", url: "/docs/skills/weekly-website-report" },
  { name: "Security", url: "/docs/skills/security" },
  { name: "Concepts" },
  { name: "How a run works", url: "/docs/skills/how-a-run-works" },
  { name: "Anatomy of a finding", url: "/docs/skills/anatomy-of-a-finding" },
  { name: "Project knowledge", url: "/docs/skills/project-knowledge" },
  { name: "Steering", url: "/docs/skills/steering" },
  { name: "Built-in skills", url: "/docs/skills/built-in" },
  { name: "What's in a skill", url: "/docs/skills/whats-in-a-skill" },
  { name: "Insights", url: "/docs/skills/insights" },
  { name: "Findings", url: "/docs/skills/findings" },
  { name: "Connectors", url: "/docs/skills/connectors" },
  { name: "Shopify stack", url: "/docs/skills/shopify-stack-connectors" },
  { name: "Acting on a finding", url: "/docs/skills/acting-on-findings" },
  { name: "Learn" },
  { name: "Pocket guide", url: "/docs/skills/pocket-guide", children: [
    { name: "101", url: "/docs/skills/pocket-guide/101" },
    { name: "Weekly check-up", url: "/docs/skills/pocket-guide/weekly-check-up" },
    { name: "Wasted ad spend", url: "/docs/skills/pocket-guide/wasted-ad-spend" },
    { name: "Landing page fixes", url: "/docs/skills/pocket-guide/landing-page-fixes" },
    { name: "Form drop-off", url: "/docs/skills/pocket-guide/form-drop-off" },
    { name: "Traffic drop detective", url: "/docs/skills/pocket-guide/traffic-drop-detective" },
    { name: "Search titles", url: "/docs/skills/pocket-guide/search-titles" },
    { name: "Build my dashboard", url: "/docs/skills/pocket-guide/dashboard" },
  ] },
  { name: "Resources" },
  { name: "Troubleshooting", url: "/docs/skills/troubleshooting" },
  { name: "FAQ", url: "/docs/skills/faq" },
];

const privacyNav: NavItem[] = [
  { name: "Data and privacy", url: "/docs/privacy" },
];

const learnNav: NavItem[] = [
  { name: "How to check your website traffic", url: "/docs/learn/check-website-traffic" },
  { name: "Bounce rate", url: "/docs/learn/bounce-rate" },
  { name: "UTM tags", url: "/docs/learn/utm-tags" },
  { name: "Revenue tracking", url: "/docs/learn/revenue-tracking" },
  { name: "Attribution models", url: "/docs/learn/attribution" },
  { name: "ROAS by ad", url: "/docs/learn/ad-roas" },
  { name: "How to track website traffic", url: "/docs/learn/track-website-traffic" },
  { name: "Bot traffic", url: "/docs/learn/bot-traffic" },
  { name: "Mobile app analytics", url: "/docs/learn/mobile-app-analytics" },
  { name: "Google Analytics scopes", url: "/docs/learn/google-analytics-scopes" },
  { name: "GEO and AI search", url: "/docs/learn/geo" },
];

const guidesNav: NavItem[] = [
  { name: "Troubleshooting", url: "/docs/troubleshooting" },
  { name: "Why did my traffic drop?", url: "/docs/troubleshooting/traffic-drop" },
];

const compareNav: NavItem[] = [
  { name: "Overview", url: "/docs/compare" },
  { name: "Head to head" },
  { name: "vs Google Analytics", url: "/docs/compare/google-analytics" },
  { name: "vs PostHog", url: "/docs/compare/posthog" },
  { name: "vs Plausible", url: "/docs/compare/plausible" },
  { name: "vs Umami", url: "/docs/compare/umami" },
  { name: "vs Fathom", url: "/docs/compare/fathom" },
  { name: "vs Matomo", url: "/docs/compare/matomo" },
  { name: "vs Simple Analytics", url: "/docs/compare/simple-analytics" },
  { name: "vs Cloudflare Web Analytics", url: "/docs/compare/cloudflare-web-analytics" },
  { name: "vs Lodd", url: "/docs/compare/lodd" },
  { name: "vs mcp-analytics", url: "/docs/compare/mcp-analytics" },
  ...vsFor().map(t => ({ name: `vs ${t.name}`, url: `/docs/${vsSlug(t)}` })),
  { name: "Alternatives" },
  { name: "Web analytics tools", url: "/docs/compare/web-analytics-tools" },
  { name: "Google Analytics alternatives", url: "/docs/compare/google-analytics-alternatives" },
  { name: "PostHog alternatives", url: "/docs/compare/posthog-alternatives" },
  ...alternativesFor().map(t => ({ name: `${t.name} alternatives`, url: `/docs/${alternativesSlug(t)}` })),
  ...bestPages().map(p => ({ name: p.title, url: p.path })),
  { name: "Vercel Analytics alternatives", url: "/docs/compare/vercel-analytics" },
  { name: "PostHog vs Plausible", url: "/docs/compare/posthog-vs-plausible" },
  { name: "Product analytics platforms", url: "/docs/compare/product-analytics-platforms" },
  { name: "MCP servers" },
  { name: "Best analytics MCP servers", url: "/docs/compare/best-analytics-mcp-servers" },
  { name: "Google Analytics MCP", url: "/docs/compare/google-analytics-mcp" },
  { name: "PostHog MCP", url: "/docs/compare/posthog-mcp" },
  { name: "Search Console MCP", url: "/docs/compare/google-search-console-mcp" },
];

const referenceNav: NavItem[] = [
  { name: "Metrics and dimensions", url: "/docs/reference/metrics" },
  { name: "Sources", url: "/docs/reference/sources" },
  { name: "Tag JavaScript API", url: "/docs/reference/tag-api" },
  { name: "Changelog", url: "/docs/reference/changelog" },
];

/**
 * The tabs, each a list of sections. A section is one accordion in the sidebar (open on the page you're on); inside
 * it, divider rows are group labels, and an item's children fold under it.
 */
export const docsMenu: NavItem = {
  name: "Docs",
  url: "/docs",
  children: [
    { name: "Documentation", url: "/docs", children: [
      { name: "Get started", url: "/docs", children: gettingStartedNav },
      { name: "Tracking", url: "/docs/tracking", children: trackingNav },
      { name: "Sources", url: "/docs/sources", children: sourcesNav },
      { name: "Your agent (MCP)", url: "/docs/model-context-protocol", children: mcpNav },
      { name: "Skills", url: "/docs/skills", children: skillsNav },
      { name: "Data and privacy", url: "/docs/privacy", children: privacyNav },
    ] },
    { name: "Guides", url: "/docs/troubleshooting", children: [
      { name: "Troubleshooting", url: "/docs/troubleshooting", children: guidesNav },
      { name: "Compare", url: "/docs/compare", children: compareNav },
      { name: "Learn", url: "/docs/learn/check-website-traffic", children: learnNav },
      { name: "Answers", url: `/docs/${answerSlug(ANSWERS[0]!)}`, children: ANSWERS.map(a => ({ name: a.question, url: `/docs/${answerSlug(a)}` })) },
    ] },
    { name: "Reference", url: "/docs/reference/metrics", children: [{ name: "Reference", url: "/docs/reference/metrics", children: referenceNav }] },
  ],
};

/** Every page the navigation lists, in reading order, with its tab, its section (`group`) and the label above it (`sub`). */
export function navPages(): { url: string; name: string; tab: string; group: string; sub: string }[] {
  const out: { url: string; name: string; tab: string; group: string; sub: string }[] = [];
  for (const tab of docsMenu.children!) for (const section of tab.children ?? []) {
    let sub = "";
    const walk = (items: NavItem[]) => { for (const i of items) { if (!i.url) sub = i.name; else out.push({ url: i.url, name: i.name, tab: tab.name, group: section.name, sub }); if (i.children) walk(i.children); } };
    walk(section.children ?? []);
  }
  return out;
}
