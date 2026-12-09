/**
 * Every docs page (hand-written under contents/docs, and generated from the code) in the navigation's order, and the
 * files the site build writes for them: the static HTML page and the `.md` copy of each, and the stylesheet.
 */
import { navPages } from "../navs/index.ts";
import { handWritten, SITE, type DocPage } from "./content.ts";
import { docHtml } from "./layout.ts";
import { docMarkdown } from "./render.ts";
import CSS from "./docs.css?raw";
import { mcpToolsPage } from "./gen/mcp-tools.ts";
import { metricsPage } from "./gen/metrics.ts";
import { changelogPage } from "./gen/changelog.ts";
import { sourcesRefPage, withSourceHead } from "./gen/sources.ts";
import { builtinPage, guidePages } from "./gen/skills.ts";
import { platformPages } from "./gen/platforms.ts";
import { competitorPages } from "./gen/competitors.ts";
import { answerPages } from "./gen/answers.ts";
import { featurePages } from "./gen/platform-features.ts";

/** The pages built in code from the product's own modules. */
const generated = () => [mcpToolsPage(), metricsPage(), sourcesRefPage(), changelogPage(), builtinPage(), ...guidePages(), ...platformPages(), ...competitorPages(), ...answerPages(), ...featurePages()];

/** Two pages with one slug would write one file twice, the later one silently: the build stops instead. */
export function checkUnique(pages: DocPage[]): DocPage[] {
  const seen = new Set<string>();
  for (const p of pages) { if (seen.has(p.slug)) throw new Error(`${p.slug || "index"}: defined twice (a file under contents/docs and a generated page, or two generators)`); seen.add(p.slug); }
  return pages;
}

/** Every page, in the navigation's order; a page the navigation doesn't list comes last (a test forbids it). */
export function allDocs(): DocPage[] {
  const pages = checkUnique([...handWritten().map(withSourceHead), ...generated()]);
  const order = new Map(navPages().map((n, i) => [n.url, i]));
  return [...pages].sort((a, b) => (order.get(a.path) ?? 1e6) - (order.get(b.path) ?? 1e6));
}

export function docsFiles(): { path: string; body: string }[] {
  const all = allDocs();
  return [
    ...all.flatMap(p => [
      { path: p.slug ? `docs/${p.slug}/index.html` : "docs/index.html", body: docHtml(p, all) },
      { path: p.md.slice(1), body: docMarkdown(p) },
    ]),
    { path: "docs/docs.css", body: CSS },
  ];
}

/** The docs' lines in llms.txt: one per page, grouped by tab, with its one-line description. */
export function docsLlmsSection(): string[] {
  const all = new Map(allDocs().map(p => [p.path, p])), nav = navPages(), tabs = [...new Set(nav.map(n => n.tab))];
  return ["## Docs", "", ...tabs.flatMap(t => [`### ${t}`, "", ...nav.filter(n => n.tab === t && all.has(n.url)).map(n => { const p = all.get(n.url)!; return `- [${p.title}](${SITE}${p.md}): ${p.description}`; }), ""])];
}
