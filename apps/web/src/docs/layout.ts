/**
 * A docs page as a whole static HTML page: a top bar with the three tabs, the tab's sidebar,
 * the article (title, description, Copy page and Open in Claude / ChatGPT, the body) and "On this page". Complete without
 * JavaScript; a few lines of script add Copy page and the mobile menu. No React: Caddy serves it as a file.
 */
import { APP_URL, CURSOR_INSTALL } from "../lib/tag.ts";
import { ID } from "../lib/site.ts";
import { LEGAL, LEGAL_PAGES } from "../lib/legal.ts";
import { SITE } from "./content.ts";
import { type DocPage } from "./content.ts";
import { docsMenu, navPages, type NavItem } from "../navs/index.ts";
import { anchor, headings, renderMarkdown } from "./render.ts";
import CSS from "./docs.css?raw";
import SHELL from "../../index.html?raw";

/** Our own tag, Google Tag Manager and the favicon, from the app's index.html, so the docs count as the site does and the
 * ids live in one file. */
const OWN_TAG = /<!-- Our own tag[\s\S]*?<\/script>/.exec(SHELL)?.[0] ?? "";
const GTM_TAG = /<!-- Google Tag Manager[\s\S]*?<\/script>/.exec(SHELL)?.[0] ?? "";
const ICON = [...SHELL.matchAll(/<link rel="(?:icon|apple-touch-icon|manifest)"[^>]*>/g)].map(m => m[0]).join("\n");

/** The stylesheet's version: a hash of its text, so Cloudflare's and the browser's caches never serve an old one. */
const CSS_V = [...CSS].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7).toString(36).replace("-", "");

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const svg = (body: string, size = 16) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const LOGO = svg('<path d="M4 17.5 9.5 12l3.5 3.5L20 8.5"/><circle cx="20" cy="8.5" r="1.6" fill="currentColor"/>', 20);

const I = {
  copy: svg('<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>', 15),
  eye: svg('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>', 15),
  out: svg('<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>', 15),
  term: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M13 15h4"/>', 15),
  cube: svg('<path d="M12 2 3 7v10l9 5 9-5V7z"/><path d="m3 7 9 5 9-5M12 12v10"/>', 15),
  code: svg('<path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/>', 15),
  down: svg('<path d="m6 9 6 6 6-6"/>', 14),
};
const MCP = "https://mcp.nextanalytica.app/mcp";
/** The tabs' icons: a book, books, a terminal. */
const TAB_ICONS: Record<string, string> = {
  Documentation: svg('<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>', 17),
  Guides: svg('<path d="M4 4h4v16H4zM10 4h4v16h-4z"/><path d="m16 5 3.5-1 3 15-3.5 1z"/>', 17),
  Reference: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M13 15h4"/>', 17),
};
const SPARK = svg('<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>', 16);
const LIST = svg('<path d="M4 6h16M4 12h10M4 18h13"/>', 15);
/** Cursor's and VS Code's own install links for a remote MCP server (their docs' deeplink formats). */
const CURSOR = CURSOR_INSTALL;
const VSCODE = `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: "nextanalytica", type: "http", url: MCP }))}`;

/**
 * The page's actions, a "Copy page" button with its menu: first what to do with this page, then, under
 * "Connect your agent", the installs, one verb for all three (Claude Code's copies its command; Cursor's and
 * VS Code's open their own install links).
 */
function actions(p: DocPage): string {
  const item = (icon: string, label: string, attrs: string, tag: "a" | "button" = "a") =>
    `<${tag} class="pitem" ${attrs}>${icon}<span class="pt">${esc(label)}</span></${tag}>`;
  return `<div class="pacts"><button type="button" class="pcopy" data-copy="${p.md}">${I.copy}<span>Copy page</span></button>`
    + `<details class="pmenu"><summary aria-label="More ways to use this page">${I.down}</summary><div class="pdrop">`
    + item(I.copy, "Copy as Markdown", `type="button" data-copy="${p.md}"`, "button")
    + item(I.eye, "View as Markdown", `href="${p.md}"`)
    + item(I.out, "Open in ChatGPT", `href="https://chatgpt.com/?q=${ask(p)}" rel="noopener"`)
    + item(I.out, "Open in Claude", `href="https://claude.ai/new?q=${ask(p)}" rel="noopener"`)
    + `<hr><div class="plabel">Connect your agent</div>`
    + item(I.term, "Add to Claude Code", `type="button" data-text="claude mcp add --transport http nextanalytica ${MCP}" title="Copies the command; paste it into your terminal"`, "button")
    + item(I.cube, "Add to Cursor", `href="${esc(CURSOR)}"`)
    + item(I.code, "Add to VS Code", `href="${esc(VSCODE)}"`)
    + `</div></details></div>`;
}

/**
 * The end of every page: Related (the other pages of its section, the same group first, each with its
 * one line), Still have questions? (a box that opens Claude with the question and this page), and Was this page
 * useful? (sent as our own tag's event `docs_feedback`). Not headings, so the page's own outline stays its own.
 */
function footer(p: DocPage, all: DocPage[]): string {
  const nav = navPages(), me = nav.find(n => n.url === p.path), byPath = new Map(all.map(x => [x.path, x]));
  const mates = nav.filter(n => n.url !== p.path && me && n.group === me.group);
  const related = [...mates.filter(n => n.sub === me?.sub), ...mates.filter(n => n.sub !== me?.sub)].slice(0, 6)
    .map(n => byPath.get(n.url)).filter((x): x is DocPage => !!x);
  return `<footer class="dfoot">`
    + (related.length ? `<div class="fh">Related</div><ul class="frel">${related.map(r => `<li><a href="${r.path}">${esc(r.title)}</a>: ${esc(r.description)}</li>`).join("")}</ul>` : "")
    + `<div class="fh">Still have questions?</div>`
    + `<form class="fask" action="https://claude.ai/new" method="get" target="_blank" data-page="${SITE}${p.md}"><input name="q" placeholder="Ask your agent about this page…" aria-label="Your question" autocomplete="off"><button type="submit">Ask Claude</button></form>`
    + `<div class="fh">Was this page useful?</div>`
    + `<div class="fuse" data-path="${p.path}"><button type="button" data-useful="yes">${svg('<path d="M7 10v11M15 5.9 14 10h5.8a2 2 0 0 1 2 2.3l-1.4 7a2 2 0 0 1-2 1.7H7V10l4-8a3 3 0 0 1 4 3.9z"/>', 22)}<span>Helpful</span></button>`
    + `<button type="button" data-useful="no">${svg('<path d="M17 14V3M9 18.1 10 14H4.2a2 2 0 0 1-2-2.3l1.4-7A2 2 0 0 1 5.6 3H17v11l-4 8a3 3 0 0 1-4-3.9z"/>', 22)}<span>Could be better</span></button></div>`
    + `<p class="fthanks" hidden></p>`
    // the site's footer, the same as on every other page: Docs, Changes, and the legal pages in one Legal menu
    + `<nav class="fsite" aria-label="nextanalytica"><a href="/">© nextanalytica, 2026</a><a class="fr" href="/docs">Docs</a><a href="/changes">Changes</a>`
    + `<details class="fmenu"><summary>Legal${I.down}</summary><div class="pdrop up">${LEGAL_PAGES.map(l => `<a class="pitem" href="/${l}">${LEGAL[l].h}</a>`).join("")}</div></details>`
    + `</nav>`
    + `</footer>`;
}

/** The tab's and search results' title: the page's own search title, else its title with the brand, kept under 60. */
export const titleOf = (p: DocPage) => p.seoTitle ?? (`${p.title} | nextanalytica docs`.length <= 60 ? `${p.title} | nextanalytica docs` : `${p.title} | nextanalytica`);
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const longDate = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}, ${d.slice(0, 4)}`;

/** Pages that are questions and answers: their questions also go out as FAQPage data. */
const FAQ_PAGES = new Set(["/faq", "/docs/model-context-protocol/faq", "/docs/skills/faq", "/docs/troubleshooting"]);
/** What a Compare page is about, so search engines and AI answers keep the two products apart. */
const ABOUT: Record<string, [string, string]> = {
  "/docs/compare/posthog": ["PostHog", "https://posthog.com"],
  "/docs/compare/plausible": ["Plausible Analytics", "https://plausible.io"],
  "/docs/compare/google-analytics": ["Google Analytics 4", "https://marketingplatform.google.com/about/analytics/"],
  "/docs/compare/lodd": ["Lodd", "https://lodd.dev"],
  "/docs/compare/mcp-analytics": ["mcp-analytics", "https://mcp-analytics.com"],
  "/docs/compare/umami": ["Umami", "https://umami.is"],
};
/** Markdown to plain text for structured data: links keep their words, code its text. */
const plain = (md: string) => md.replace(/```[\s\S]*?```/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*`>#]/g, "").replace(/\s+/g, " ").trim();

/**
 * The page's structured data, for search engines and AI answers: where it sits (BreadcrumbList: Docs, its section,
 * the page), what it is (TechArticle, with its last update), and, on FAQ pages, every question with its answer.
 */
function schema(p: DocPage, nav: { group: string } | undefined): string {
  const ld = (o: object) => `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", ...o }).replace(/</g, "\\u003c")}</script>`;
  const section = docsMenu.children!.flatMap(t => t.children ?? []).find(s => s.name === nav?.group);
  // a page outside /docs (the FAQ, Platform, Pricing…) sits under the site; a section that is /docs itself isn't repeated
  const crumbs = !p.path.startsWith("/docs") ? [{ name: "nextanalytica", url: "/" }, { name: p.title, url: p.path }]
    : [{ name: "Docs", url: "/docs" }, ...(section && section.url !== p.path && section.url !== "/docs" ? [{ name: section.name, url: section.url! }] : []), ...(p.path !== "/docs" ? [{ name: p.title, url: p.path }] : [])];
  const about = ABOUT[p.path];
  const out = [
    ld({ "@type": "BreadcrumbList", itemListElement: crumbs.map((c, i) => ({ "@type": "ListItem", position: i + 1, name: c.name, item: SITE + c.url })) }),
    ld({ "@type": "TechArticle", "@id": `${SITE}${p.path}#article`, headline: p.title, description: p.description, dateModified: p.updated,
      url: SITE + p.path, mainEntityOfPage: SITE + p.path, image: `${SITE}/og.png`, inLanguage: "en", isPartOf: { "@id": ID.website },
      author: { "@id": ID.organization }, publisher: { "@id": ID.organization },
      ...(about ? { about: [{ "@type": "SoftwareApplication", name: about[0], url: about[1] }, { "@id": ID.software }] } : {}) }),
  ];
  if (FAQ_PAGES.has(p.path)) {
    const qa = [...p.body.matchAll(/^#{2,3} (.+\?)\n([\s\S]*?)(?=^#{2,3} |(?![\s\S]))/gm)].map(m => ({ q: m[1]!.replace(/[`"]/g, ""), a: plain(m[2]!) })).filter(x => x.a);
    if (qa.length) out.push(ld({ "@type": "FAQPage", mainEntity: qa.map(x => ({ "@type": "Question", name: x.q, acceptedAnswer: { "@type": "Answer", text: x.a } })) }));
  }
  return out.join("\n");
}

const ask = (p: DocPage) => encodeURIComponent(`Read ${SITE}${p.md} and help me with nextanalytica.`);

const SCRIPT = `<script>
for (const b of document.querySelectorAll("[data-copy],[data-text]")) b.addEventListener("click", async () => {
  const l = b.querySelector("span"), t = l.textContent;
  try { await navigator.clipboard.writeText(b.dataset.text ?? await (await fetch(b.dataset.copy)).text()); l.textContent = "Copied"; }
  catch { l.textContent = "Couldn't copy"; }
  setTimeout(() => { l.textContent = t; }, 1600);
});
const ask = document.querySelector(".fask");
ask?.addEventListener("submit", e => {
  const q = ask.q.value.trim(); if (!q) { e.preventDefault(); return; }
  ask.q.value = q + "\\n\\nUse this page of nextanalytica's docs: " + ask.dataset.page;
  setTimeout(() => { ask.q.value = q; });
});
const use = document.querySelector(".fuse");
use?.addEventListener("click", e => {
  const b = e.target.closest("[data-useful]"); if (!b) return;
  window.nextanalytica?.track("docs_feedback", { page: use.dataset.path, useful: b.dataset.useful });
  use.hidden = true;
  const t = document.querySelector(".fthanks"); t.hidden = false;
  t.textContent = b.dataset.useful === "yes" ? "Thanks! Glad it helped." : "Thanks. What was missing? Write to hello@nextanalytica.app and we'll fix the page.";
});
// search: filters the sidebar's pages by name; sections with a match open; Cmd/Ctrl+K focuses it
const find = document.querySelector("[data-find]");
find?.addEventListener("input", () => {
  const q = find.value.trim().toLowerCase();
  for (const sec of document.querySelectorAll(".ssec")) {
    let hit = false;
    for (const a of sec.querySelectorAll(".sbody a")) { const m = !q || a.textContent.toLowerCase().includes(q); a.style.display = m ? "" : "none"; hit ||= m && !!q; }
    for (const l of sec.querySelectorAll(".ssub")) l.style.display = q ? "none" : "";
    if (q) { sec.style.display = hit ? "" : "none"; sec.open = hit; } else { sec.style.display = ""; }
  }
});
document.addEventListener("keydown", e => { if ((e.metaKey || e.ctrlKey) && e.key === "k") { e.preventDefault(); find?.focus(); } });
// On this page: the section you're reading is marked
const toc = [...document.querySelectorAll(".dtoc a")], heads = toc.map(a => document.getElementById(a.hash.slice(1))).filter(Boolean);
const mark = () => { let cur = heads[0]; for (const h of heads) if (h.getBoundingClientRect().top < 120) cur = h; for (const a of toc) a.classList.toggle("on", cur && a.hash === "#" + cur.id); };
if (heads.length) { addEventListener("scroll", mark, { passive: true }); mark(); }
const menu = document.querySelector(".pmenu");
document.addEventListener("click", e => { if (menu && !menu.contains(e.target)) menu.open = false; });
document.addEventListener("keydown", e => { if (e.key === "Escape" && menu) menu.open = false; });
document.querySelector("[data-menu]")?.addEventListener("click", () => document.body.classList.toggle("menu-open"));
</script>`;

/** True when the page is this item or one of its children. */
const holds = (i: NavItem, here: string): boolean => i.url === here || (i.children ?? []).some(c => holds(c, here));

/**
 * The sidebar of one tab: each section an accordion (open on the page you're on, and always when
 * the tab has one section); divider rows as group labels; an item with children folds them under it, open on any of
 * them. Native <details>, so it works without JavaScript.
 */
function sideNav(sections: NavItem[], here: string): string {
  const link = (i: NavItem, cls = "") => {
    const on = i.url === here, c = [cls, on ? "on" : ""].filter(Boolean).join(" ");
    return `<a href="${i.url}"${c ? ` class="${c}"` : ""}${on ? ' aria-current="page"' : ""}>${esc(i.name)}</a>`;
  };
  const items = (list: NavItem[]) => list.map(i => !i.url ? `<div class="ssub">${esc(i.name)}</div>`
    : i.children?.length ? `<details class="sitem"${holds(i, here) ? " open" : ""}><summary>${link(i)}</summary>${i.children.map(c => link(c, "sub")).join("")}</details>`
    : link(i)).join("");
  return sections.map(s => `<details class="ssec"${sections.length === 1 || holds(s, here) ? " open" : ""}><summary>${esc(s.name)}</summary><div class="sbody">${items(s.children ?? [])}</div></details>`).join("");
}

export function docHtml(p: DocPage, _all: DocPage[]): string {
  const canonical = `${SITE}${p.path}`, nav = navPages().find(n => n.url === p.path);
  const tab = docsMenu.children!.find(t => t.name === nav?.tab) ?? docsMenu.children![0]!;
  const sidebar = sideNav(tab.children ?? [], p.path);
  const tabs = docsMenu.children!.map(t => `<a href="${t.url}"${t === tab ? ' class="on"' : ""}>${TAB_ICONS[t.name] ?? ""}${esc(t.name)}</a>`).join("");
  const toc = headings(p);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(titleOf(p))}</title>
<meta name="description" content="${esc(p.description)}">
<link rel="canonical" href="${canonical}">
<link rel="alternate" type="text/markdown" href="${p.md}">
<link rel="help" href="${SITE}/llms.txt">
<meta property="og:title" content="${esc(titleOf(p))}">
<meta property="og:type" content="article">
<meta property="og:site_name" content="nextanalytica">
<meta property="og:image" content="${SITE}/og.png">
<meta name="twitter:card" content="summary_large_image">
${schema(p, nav)}
<meta property="og:description" content="${esc(p.description)}">
<meta property="og:url" content="${canonical}">
${ICON}
${OWN_TAG}
${GTM_TAG}
<link rel="stylesheet" href="/docs/docs.css?v=${CSS_V}">
</head>
<body>
<header class="dtop"><a class="dlogo" href="/">${LOGO}<span>nextanalytica</span><span class="dtag">Docs</span></a><nav class="dtabs">${tabs}</nav><div class="dtopr"><a class="dsign" href="${APP_URL}">Sign in</a><a class="dstart" href="${APP_URL}">Get started</a></div><button class="dmenu" type="button" data-menu aria-label="Menu">Menu</button></header>
<div class="dwrap">
  <nav class="dside" aria-label="${esc(tab.name)}"><div class="dtools"><div class="dfind"><input type="search" placeholder="Search…" data-find aria-label="Search the docs"><kbd>⌘K</kbd></div><a class="dask" href="https://claude.ai/new?q=${encodeURIComponent(`Read ${SITE}/llms.txt and help me with nextanalytica.`)}" rel="noopener" aria-label="Ask Claude about the docs" title="Ask Claude about the docs">${SPARK}</a></div><div class="mtabs">${tabs}</div>${sidebar}</nav>
  <div class="dcard"><main class="dmain">
    <article>
      <div class="deyebrow">${esc(nav?.group ?? "")}</div>
      <div class="dhead"><h1>${esc(p.title)}</h1>${actions(p)}</div>
      <p class="dlede">${esc(p.description)}</p>
      <p class="dupd">Updated <time datetime="${p.updated}">${longDate(p.updated)}</time></p>
      ${renderMarkdown(p.body)}
      ${footer(p, _all)}
    </article>
  </main>
  <aside class="dtoc">${toc.length ? `<div class="ttitle">${LIST}On this page</div>${toc.map(h => `<a href="#${anchor(esc(h))}">${esc(h)}</a>`).join("")}` : ""}</aside>
  </div>
</div>
${SCRIPT}
</body>
</html>
`;
}
