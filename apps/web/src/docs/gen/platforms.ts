/**
 * One page per platform the tag supports: how to add nextanalytica to it, send events, pass consent, see AI crawlers
 * and record orders. Written from the same list and snippets the Site screen shows people (src/lib/tag.ts:
 * PLATFORMS, FW, PASTE_WHERE, PM), so a page can't give an install step the product doesn't. WordPress and
 * WooCommerce have their own hand-written page, and plain HTML is the Installation page.
 */
import { PLATFORMS, FW, PASTE_WHERE, PM, PLAT } from "../../lib/tag.ts";
import { NEWEST, pathOf, type DocPage } from "../content.ts";

/** Platforms covered elsewhere: the hand-written WordPress page and the Installation page (plain HTML). */
const ELSEWHERE = new Set(["web", "wordpress", "woocommerce"]);
/** Platforms whose own sender passes AI crawler hits (src: contents/docs/tracking/ai-crawlers.mdx). */
const CRAWLER_SENDER: Record<string, string> = {
  nextjs: "Next.js middleware: call `sendCrawlerHit` from `@nextanalytica/tag/next/crawlers` in `middleware.ts`, with a server key.",
};
/** Platforms where a purchase can't run our script on the confirmation page we know of: no order section. */
const NO_ORDER = new Set(["shopify"]);

export const platformIds = (): string[] => PLATFORMS.flatMap(([, l]) => l.map(([id]) => id)).filter(id => !ELSEWHERE.has(id));
export const platformSlug = (id: string) => `platforms/${id}`;

/** How a page names the site: "a Webflow site", but "a site with Google Tag Manager". */
const siteOf = (id: string, name: string) => (id === "gtm" ? "a site with Google Tag Manager" : `a ${name} site`);

const TAG_LINE = '<script async src="https://t.nextanalytica.app/t.js" data-project="na_…"></script>';

function seoTitleFor(name: string): string {
  const options = [`${name} Analytics: Cookieless, Read by Your Agent`, `${name} Analytics Without Cookies`, `${name} analytics | nextanalytica`];
  return options.find(t => t.length <= 60) ?? `${name} analytics`;
}

function installSection(id: string, name: string): string[] {
  const kind = PLAT[id]!.kind;
  const fw = FW[id];
  if (kind === "paste") return [
    `In ${name}: ${PASTE_WHERE[id]}`,
    "",
    "```html",
    TAG_LINE,
    "```",
    "",
    "Copy the line with your project's key from **Site**: `na_…` is that key. Never make one up: a line written from memory counts nothing.",
  ];
  const lines = [
    "Install the package:",
    "",
    "```bash",
    PM.pnpm,
    "```",
    "",
  ];
  if (fw) lines.push(
    `Then add it once, in \`${fw.file}\`${fw.note ? ` (${fw.note.replace(/\.$/, "")})` : ""}:`,
    "",
    "```tsx title=\"" + fw.file + "\"",
    fw.code("na_…"),
    "```",
  );
  else lines.push(
    "Then start it once, where your app starts in the browser:",
    "",
    "```ts",
    "import nextanalytica from '@nextanalytica/tag'",
    "",
    "nextanalytica.init('na_…')",
    "```",
  );
  lines.push("", "`na_…` is your project's key, from **Site**. The package adds the same tag line and counts client-side navigation, so every route change is a page view.");
  return lines;
}

function eventsSection(id: string): string[] {
  const paste = PLAT[id]!.kind === "paste";
  return paste ? [
    "Send the actions that matter, such as a sign-up, from a script on the page:",
    "",
    "```js",
    'window.nextanalytica?.track("signup_completed", { plan: "team" });',
    "```",
    "",
    ...(id === "gtm" ? ["In Google Tag Manager, events you already push to the `dataLayer` can reach nextanalytica too: see [Events from Google's dataLayer](/docs/tracking/datalayer).", ""] : []),
    "Mark the events that count as conversions, and your agent reads conversion rates by channel and page. See [Custom events](/docs/tracking/custom-events).",
  ] : [
    "Send the actions that matter from your code:",
    "",
    "```ts",
    "import { track } from '@nextanalytica/tag'",
    "",
    "track('signup_completed', { plan: 'team' })",
    "```",
    "",
    "Calls made before the tag has loaded wait and go in order. Mark the events that count as conversions, and your agent reads conversion rates by channel and page. See [Custom events](/docs/tracking/custom-events).",
  ];
}

function consentSection(id: string): string[] {
  const paste = PLAT[id]!.kind === "paste";
  const link = id === "nextjs" ? " See [Next.js cookies and analytics](/docs/tracking/nextjs-cookie-consent)." : ["react", "remix", "react-router"].includes(id) ? " See [React cookie consent and analytics](/docs/tracking/react-cookie-consent)." : "";
  return [
    "The tag counts without cookies until the visitor answers your banner, so people who never click it are still counted. Pass the answer on every page:",
    "",
    "```" + (paste ? "js" : "ts"),
    paste ? "window.nextanalytica?.consent(true); // or false" : "import { consent } from '@nextanalytica/tag'\n\nconsent(true) // or false",
    "```",
    "",
    `A yes starts a first-party id; a no stops the tag sending and removes what it kept.${link} More in [Cookieless counting and consent](/docs/tracking/cookieless-and-consent).`,
  ];
}

function crawlerSection(id: string, name: string): string[] {
  const own = CRAWLER_SENDER[id];
  return [
    "AI crawlers such as GPTBot and ChatGPT-User never run the tag. A sender on your server passes their hits, so your agent sees which pages AI assistants read and which visits followed.",
    "",
    own ? `- **${name}:** ${own}` : `- **${name} behind Cloudflare:** a Cloudflare Worker in front of the site passes the hits.`,
    ...(own ? ["- **Behind Cloudflare:** a Cloudflare Worker works too."] : []),
    "",
    "See [AI crawlers](/docs/tracking/ai-crawlers) for the setup, and [AI traffic analytics](/docs/tracking/ai-traffic) for what you get.",
  ];
}

function orderSection(id: string): string[] {
  // Shopify's checkout runs on Shopify's pages: its orders come from the Shopify source, not the tag
  if (id === "shopify") return ["## How do you record orders?", "", "Install the nextanalytica app from [the Shopify source](/docs/sources/shopify): it adds the tag to every page, watches the checkout with a Shopify pixel, and copies your paid orders every hour, each with the visit it came from.", ""];
  if (NO_ORDER.has(id)) return [];
  const paste = PLAT[id]!.kind === "paste";
  return [
    "## How do you record orders?",
    "",
    "Where the order is confirmed:",
    "",
    "```" + (paste ? "js" : "ts"),
    paste ? 'window.nextanalytica?.order({ ref: "A-10492", value: 129.9, currency: "EUR" });' : "import { order } from '@nextanalytica/tag'\n\norder({ ref: 'A-10492', value: 129.9, currency: 'EUR' })",
    "```",
    "",
    "`ref` makes a repeated call count once. Orders your server confirms can go from the server instead: see [Revenue tracking](/docs/learn/revenue-tracking).",
    "",
  ];
}

export function platformPage(id: string): DocPage {
  const name = PLAT[id]!.nm;
  const paste = PLAT[id]!.kind === "paste";
  const slug = platformSlug(id);
  const lead = paste
    ? `To add analytics to ${siteOf(id, name)}, add nextanalytica's tag line once, so it runs on every page; the steps for ${name} are below. It counts visits, where they came from and what they led to, without cookies until a visitor agrees, and your agent (Claude, Cursor, Codex) reads the numbers over MCP.`
    : `To add analytics to a ${name} app, install \`@nextanalytica/tag\` and add it once${FW[id] ? ` in \`${FW[id]!.file}\`` : " where the app starts"}. It counts visits and client-side page views, where they came from and what they led to, without cookies until a visitor agrees, and your agent (Claude, Cursor, Codex) reads the numbers over MCP.`;
  const body = [
    lead,
    "",
    `> **Tip:** Connected agents do this for you: ask "Add nextanalytica to ${siteOf(id, name).replace(/^an? /, "my ")}". It calls \`get_tag\`, shows you the change and asks before committing.`,
    "",
    `## How do you add nextanalytica to ${name}?`,
    "",
    ...installSection(id, name),
    "",
    "## How do you send events?",
    "",
    ...eventsSection(id),
    "",
    "## How does consent work?",
    "",
    ...consentSection(id),
    "",
    ...orderSection(id),
    "## Can you see AI crawlers?",
    "",
    ...crawlerSection(id, name),
    "",
    "## How do you check it works?",
    "",
    "Ask your agent \"Check my nextanalytica setup\": `check_setup` lists the hosts that sent something and what to do next. Then ask:",
    "",
    "- \"How many visits did we have this week, and from where?\"",
    "- \"Which pages do people land on from Google and from ChatGPT?\"",
    "- \"Which channel brings sign-ups?\"",
    "",
    "## Next steps",
    "",
    "- [Add the tag](/docs/tracking/installation)",
    "- [Custom events](/docs/tracking/custom-events)",
    "- [How to track website traffic](/docs/learn/track-website-traffic)",
  ].join("\n");
  const description = `Add analytics to ${name}${paste ? "" : " with @nextanalytica/tag"}: install, events, consent and AI crawlers, counted without cookies until a yes and read by your agent.`;
  return { slug, path: pathOf(slug), md: `${pathOf(slug)}.md`, title: `${name} analytics`, description: description.length < 160 ? description : `Add analytics to ${name}: install, events, consent and AI crawlers, read by your agent.`, body, seoTitle: seoTitleFor(name), updated: NEWEST };
}

export const platformPages = (): DocPage[] => platformIds().map(platformPage);
