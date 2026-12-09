/**
 * The site's files with the docs in them, for the build only (site.plugin.ts): lib/site.ts stays free of the docs
 * renderer, because the web app's public screens import it and would ship `marked` to every visitor.
 */
import { agentPages, llmsFull, llmsTxt, SITE_URL, siteFiles, sitemapXml, sitePages, toMarkdown, type SitePage } from "../lib/site.ts";
import { type DocPage } from "./content.ts";
import { allDocs, docsFiles, docsLlmsSection } from "./index.ts";
import { docHtml } from "./layout.ts";
import { docMarkdown } from "./render.ts";
import { reportPages } from "./gen/ai-reports.ts";

const PAGE_PATHS = ["setup", "mcp", "platform", "pricing", "install", "faq", "security", "privacy", "terms", "subprocessors", "changes"];
/** A link to another page's .md copy becomes the page itself in HTML (people get the page; agents still find the .md). */
const htmlLinks = (md: string) => md.replace(new RegExp(`${SITE_URL}/(${PAGE_PATHS.join("|")})\\.md`, "g"), "/$1");

/**
 * The agent pages (FAQ, Platform, Pricing, Install, MCP brief, Setup) as HTML in the docs' frame, so search engines,
 * and the AI answers built on them, can read them; each keeps its .md copy for agents.
 */
export function agentDocPages(): DocPage[] {
  return agentPages().map((p: SitePage) => {
    const md = toMarkdown(p, false).replace(/\n\nCanonical address: .*\n$/, "");
    const h1 = /^# (.+)$/m.exec(md)?.[1] ?? p.title;
    return { slug: p.path.slice(1), path: p.path, md: p.md, title: h1, description: p.description, updated: p.updated,
      body: htmlLinks(md.replace(/^# .+\n+/, "")), ...(p.title.length <= 60 && p.title !== h1 ? { seoTitle: p.title } : {}) };
  });
}

/** The page a missing address answers with (Caddy's handle_errors 404), in the docs' frame. */
export function notFoundPage(): DocPage {
  return { slug: "404", path: "/404", md: "/llms.txt", title: "Page not found", updated: new Date().toISOString().slice(0, 10),
    description: "There is no page at this address. The docs, the FAQ and the full index for agents are linked below.",
    body: ["## Where to go from here?", "", "- [Docs](/docs): set up the tag, connect your agent, skills and sources.", "- [FAQ](/faq): questions people ask before choosing.",
      "- [Quickstart](/docs/getting-started/quickstart)", "- [llms.txt](/llms.txt): every page, for agents."].join("\n") };
}

export function buildFiles(shell: string): { path: string; body: string }[] {
  const docs = allDocs(), pages = sitePages(), extra = agentPages(), agents = agentDocPages(), reports = reportPages();
  const replaced: Record<string, string> = {
    "llms.txt": llmsTxt(pages, extra, docsLlmsSection()),
    "llms-full.txt": llmsFull(pages, extra, docs.map(p => docMarkdown(p).split("\n").slice(2).join("\n"))),
    "sitemap.xml": sitemapXml(pages, [...agents, ...reports, ...docs]),
  };
  return [
    ...siteFiles(shell).map(f => (replaced[f.path] ? { ...f, body: replaced[f.path]! } : f)),
    ...docsFiles(),
    ...agents.map(p => ({ path: `${p.slug}/index.html`, body: docHtml(p, docs) })),
    // the AI visibility reports (gen/ai-reports.ts): each with its .md copy, like a docs page
    ...reports.flatMap(p => [{ path: `${p.slug}/index.html`, body: docHtml(p, docs) }, { path: p.md.slice(1), body: docMarkdown(p) }]),
    { path: "404.html", body: docHtml(notFoundPage(), docs).replace("<head>", '<head>\n<meta name="robots" content="noindex">') },
  ];
}
