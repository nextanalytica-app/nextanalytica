/**
 * The AI visibility reports: one page per well-known site (/tools/ai-visibility-check/<domain>) and one page that
 * compares them (/tools/ai-visibility-check/sites). Every fact comes from ai-reports.json, written by
 * scripts/ai-reports.mts with the same check the free checker runs (apps/api aicheck.ts); the words for each check are
 * the checker's own (lib/site.ts, AI_CHECK). A site we couldn't read gets no page: the reason is about our request,
 * not about how AI crawlers fare there.
 */
import { AI_CHECK } from "../../lib/site.ts";
import type { DocPage } from "../content.ts";
import ROWS from "./ai-reports.json";
import { REPORT_SITES, type ReportSite } from "./ai-report-sites.ts";

type Rule = "allowed" | "blocked" | "unspecified";
export interface Report {
  domain: string; url: string; measuredAt: string; words: number;
  checks: { key: string; pass: boolean; value: string }[];
  bots: { name: string; owner: string; purpose: string; rule: Rule }[];
}

export const HUB_PATH = `${AI_CHECK.path}/sites`;
const RULE: Record<Rule, string> = { allowed: "Allowed", blocked: "Blocked", unspecified: "Not mentioned" };
const PURPOSE = Object.fromEntries(AI_CHECK.purposes.map(([key, name]) => [key, name]));
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const day = (iso: string) => iso.slice(0, 10);
const longDay = (iso: string) => { const [y, m, d] = day(iso).split("-").map(Number); return `${MONTHS[m! - 1]} ${d}, ${y}`; };
const passed = (r: Report) => r.checks.filter(c => c.pass).length;
const check = (r: Report, key: string) => r.checks.find(c => c.key === key);

/** The sites read without an error, in REPORT_SITES' order, each with its name and group. */
export function reports(): (Report & { site: ReportSite })[] {
  const rows = new Map((ROWS as unknown as (Report | { domain: string; error: string })[]).filter((r): r is Report => !("error" in r)).map(r => [r.domain, r]));
  return REPORT_SITES.flatMap(site => { const r = rows.get(site.domain); return r ? [{ ...r, site }] : []; });
}

/**
 * stripe.com's report is at /tools/ai-visibility-check/stripe-com: Caddy answers 404 for an address that ends like a file
 * name (".com") and is no file (infra/docker/Caddyfile.prod, @missing), so the dots become hyphens.
 */
export const reportPath = (domain: string) => `${AI_CHECK.path}/${domain.replace(/\./g, "-")}`;
const again = (domain: string) => `${AI_CHECK.path}?domain=${encodeURIComponent(domain)}`;

function reportPage(r: Report & { site: ReportSite }, all: (Report & { site: ReportSite })[]): DocPage {
  const { domain, site } = r, n = passed(r), total = r.checks.length, path = reportPath(domain);
  const failed = AI_CHECK.checks.filter(([key]) => check(r, key) && !check(r, key)!.pass);
  const titles = [`Can ChatGPT Read ${domain}? AI Visibility Report`, `Can ChatGPT Read ${domain}?`, `${domain} AI visibility`];
  const descriptions = [
    `${site.name} passed ${n} of ${total} AI visibility checks on ${longDay(r.measuredAt)}: robots.txt for ${r.bots.length} AI bots, a request as GPTBot, HTML text, llms.txt and more.`,
    `${site.name} passed ${n} of ${total} AI visibility checks on ${longDay(r.measuredAt)}: robots.txt for ${r.bots.length} AI bots, GPTBot, HTML text and llms.txt.`,
    `${domain} passed ${n} of ${total} AI visibility checks on ${longDay(r.measuredAt)}.`,
  ];
  const peers = all.filter(o => o.site.group === site.group && o.domain !== domain);
  const body = [
    `${site.name}'s site passed **${n} of ${total}** checks when we read [${domain}](${r.url}) on ${longDay(r.measuredAt)}, the way AI crawlers do: as the HTML its server sends, before any script runs. No AI model was asked anything. [Check ${domain} again](${again(domain)}) for today's result, or check your own site.`,
    "",
    "## What did each check find?",
    "",
    "| Check | Result | What we saw |",
    "| --- | --- | --- |",
    ...AI_CHECK.checks.flatMap(([key, name]) => { const c = check(r, key); return c ? [`| ${name} | ${c.pass ? "Pass" : "Fix"} | ${c.value.replace(/\|/g, "/")} |`] : []; }),
    "",
    "## What would fix the rest?",
    "",
    ...(failed.length ? failed.map(([, name, why, fix]) => `- **${name}.** ${why} ${fix}`) : [`Nothing: ${domain} passed every check.`]),
    "",
    `## What does ${domain}'s robots.txt tell each AI bot?`,
    "",
    "The rule for the home page, as RFC 9309 reads robots.txt. \"Not mentioned\" means there is no rule for the bot, so it may read the site. Training crawlers are the site's choice: shutting them out doesn't keep a site out of AI search.",
    "",
    "| Bot | Owner | Why it comes | Rule |",
    "| --- | --- | --- | --- |",
    ...r.bots.map(b => `| ${b.name} | ${b.owner} | ${PURPOSE[b.purpose] ?? b.purpose} | ${RULE[b.rule]} |`),
    "",
    "Each bot's own page: [AI crawlers list](/docs/tracking/ai-crawlers-list).",
    "",
    "## How do other sites compare?",
    "",
    ...(peers.length ? [`${site.group}: ${peers.map(o => `[${o.site.name}](${reportPath(o.domain)}) (${passed(o)} of ${o.checks.length})`).join(", ")}.`, ""] : []),
    `All ${all.length} sites side by side, with what most of them get right and wrong: [AI visibility of ${all.length} well-known sites](${HUB_PATH}).`,
    "",
    "## What can't an outside check see?",
    "",
    `${AI_CHECK.cantSee} See [AI crawlers](/docs/tracking/ai-crawlers).`,
  ];
  return {
    slug: path.slice(1), path, md: `${path}.md`,
    title: `Can ChatGPT read ${domain}?`,
    seoTitle: titles.find(t => t.length <= 60)!,
    description: descriptions.find(d => d.length < 160)!,
    updated: day(r.measuredAt),
    body: body.join("\n"),
  };
}

function hubPage(all: (Report & { site: ReportSite })[]): DocPage {
  const n = all.length, newest = all.map(r => r.measuredAt).sort().at(-1)!;
  const count = (f: (r: Report) => boolean) => all.filter(f).length;
  const rule = (r: Report, name: string) => r.bots.find(b => b.name === name)?.rule;
  const shut = (r: Report) => r.bots.some(b => b.purpose !== "training" && b.name !== "Bytespider" && b.rule === "blocked");
  const training = (r: Report) => r.bots.filter(b => b.purpose === "training" && b.rule === "blocked").length;
  const groups = [...new Set(all.map(r => r.site.group))];
  const yes = (b: boolean | undefined) => (b ? "Yes" : "No");
  const body = [
    `We read the home pages of ${n} sites that developers use and compare, the way AI crawlers do: robots.txt for ${all[0]!.bots.length} AI bots, noindex, a request as GPTBot, the words in the HTML, llms.txt, schema.org, link card tags, the canonical and the sitemap. No AI model was asked anything. Read on ${longDay(newest)}.`,
    "",
    "## What did we find?",
    "",
    `- **${count(r => passed(r) === r.checks.length)} of ${n}** passed every check.`,
    `- **${count(r => !!check(r, "llms")?.pass)} of ${n}** have an llms.txt.`,
    `- **${count(r => !check(r, "schema")?.pass)} of ${n}** have no schema.org block saying who is behind the site.`,
    `- **${count(shut)} of ${n}** shut out a bot that builds AI search or fetches a page for a person.`,
    `- **${count(r => training(r) > 0)} of ${n}** shut out a training crawler from their home page, and **${count(r => rule(r, "GPTBot") === "blocked")}** shut out GPTBot. That would keep pages out of training, not out of AI search.`,
    `- **${count(r => r.bots.every(b => b.rule === "unspecified"))} of ${n}** have no robots.txt rule that covers AI bots at all, so every one may read them.`,
    `- **${count(r => !check(r, "firewall")?.pass)} of ${n}** didn't give their page to a request as GPTBot.`,
    `- **${count(r => !check(r, "text")?.pass)} of ${n}** send fewer than 300 words before scripts run.`,
    ...(all.every(r => check(r, "index") && check(r, "canonical")) ? [`- **${count(r => !check(r, "index")!.pass)} of ${n}** ask search engines not to index their home page.`, `- **${count(r => !check(r, "canonical")!.pass)} of ${n}** have no canonical naming their home page.`] : []),
    "",
    "## How did each site do?",
    "",
    ...groups.flatMap(g => [
      `### ${g}`,
      "",
      "| Site | Checks passed | llms.txt | schema.org | Words in the HTML |",
      "| --- | --- | --- | --- | --- |",
      ...all.filter(r => r.site.group === g).map(r => `| [${r.site.name}](${reportPath(r.domain)}) | ${passed(r)} of ${r.checks.length} | ${yes(check(r, "llms")?.pass)} | ${yes(check(r, "schema")?.pass)} | ${r.words} |`),
      "",
    ]),
    "## How is it measured?",
    "",
    `With the [AI visibility checker](${AI_CHECK.path}), from our server, once per site. A result is the site as it was that day: [check any of them again](${AI_CHECK.path}) for today's. The ones we couldn't read (a firewall refused our request) aren't listed.`,
    "",
    "## What can't an outside check see?",
    "",
    `${AI_CHECK.cantSee} See [AI crawlers](/docs/tracking/ai-crawlers).`,
  ];
  return {
    slug: HUB_PATH.slice(1), path: HUB_PATH, md: `${HUB_PATH}.md`,
    title: `AI visibility of ${n} well-known sites`,
    seoTitle: `AI Visibility of ${n} SaaS and Developer Sites`,
    description: `Can ChatGPT, Claude and Perplexity read ${n} well-known SaaS and developer sites? robots.txt for AI bots, llms.txt, schema and HTML text, site by site.`,
    updated: day(newest),
    body: body.join("\n"),
  };
}

/** The hub first, then one page per site. */
export function reportPages(): DocPage[] {
  const all = reports();
  return all.length ? [hubPage(all), ...all.map(r => reportPage(r, all))] : [];
}
