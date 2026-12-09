/** Reference > Changelog: what shipped, release by release, from the same list as the app's Changes screen (lib/legal.ts). */
import { CHANGES } from "../../lib/legal.ts";
import { NEWEST, pathOf, type DocPage } from "../content.ts";

export function changelogPage(): DocPage {
  const body = ["What shipped in nextanalytica, newest first. Your agent reads this before saying something can't be done.", "",
    ...CHANGES.flatMap(([v, date, items]) => [`## ${v}, ${date}`, "", ...items.map(i => `- ${i}`), ""])].join("\n");
  return { slug: "reference/changelog", path: pathOf("reference/changelog"), md: `${pathOf("reference/changelog")}.md`, title: "Changelog", seoTitle: "nextanalytica changelog: what shipped, release by release", updated: NEWEST,
    description: "What shipped in nextanalytica, release by release, newest first: new sources, tools, tag features and fixes your agent can use today.", body };
}
