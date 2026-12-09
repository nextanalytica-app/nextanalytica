/**
 * Reference > Metrics and dimensions: every metric and dimension an agent can ask for, from the catalog the server
 * answers from (packages/data/src/catalog.ts), so the names here are the names `query` takes.
 */
import { DERIVED, DIMENSION_KEYS, DIMENSIONS, METRICS, type TableKey } from "@nextanalytica/data/catalog";
import { NEWEST, pathOf, type DocPage } from "../content.ts";

const TABLE_NAMES: Record<TableKey, string> = {
  sessions: "Visitors and visits", pages: "Pages", acquisition: "Acquisition", conversions: "Conversions", forms: "Forms",
  events: "Events", vitals: "Page speed (Web Vitals)", errors: "JavaScript errors", ads: "Ad accounts", search: "Google Search Console",
  bing: "Bing Webmaster Tools", analytics: "Google Analytics 4", analytics_pages: "Google Analytics 4 pages",
  analytics_geo: "Google Analytics 4 by country and device", revenue: "Revenue and CRM", places: "Region and city", crawls: "AI crawlers", mcp: "MCP server tool calls",
};
const BETTER = { up: "Higher", down: "Lower", none: "Neither" } as const;
const cell = (s: string) => s.replace(/\|/g, "\\|");

export function metricsPage(): DocPage {
  const tables = [...new Set(METRICS.map(m => m.table))];
  const body = [
    "Every number your agent can ask for, with what it means. Your agent reads this list itself with `describe_data`, and uses these keys in `query`, so a number means the same thing in every answer.",
    "",
    "> **Note:** Money is in each source's own currency unless your agent asks for one currency; then it is converted at the European Central Bank's rate of the day.",
    "",
    ...tables.flatMap(t => [
      `## ${TABLE_NAMES[t]}`, "",
      "| Key | Name | Unit | Better | Definition |", "| --- | --- | --- | --- | --- |",
      ...METRICS.filter(m => m.table === t).map(m => `| \`${m.key}\` | ${cell(m.label)} | ${m.unit} | ${BETTER[m.better]} | ${cell(m.definition)} |`), "",
    ]),
    "## Combined metrics", "",
    "Made from two of the metrics above, possibly from different sources.", "",
    "| Key | Name | Unit | Better | Definition |", "| --- | --- | --- | --- | --- |",
    ...Object.entries(DERIVED).map(([k, d]) => `| \`${k}\` | ${cell(d.label)} | ${d.unit} | ${BETTER[d.better]} | ${cell(d.definition)} |`), "",
    "## Dimensions", "",
    "What a number can be broken down or filtered by.", "",
    "| Key | Name | Definition |", "| --- | --- | --- |",
    ...DIMENSION_KEYS.map(k => `| \`${k}\` | ${cell(DIMENSIONS[k].label)} | ${cell(DIMENSIONS[k].definition)} |`), "",
  ].join("\n");
  return { slug: "reference/metrics", path: pathOf("reference/metrics"), md: `${pathOf("reference/metrics")}.md`, title: "Metrics and dimensions", seoTitle: "Web analytics metrics and dimensions | nextanalytica", updated: NEWEST,
    description: "Every metric and dimension your agent can ask for in nextanalytica, with its key, unit, which way is better and how it's defined.", body };
}
