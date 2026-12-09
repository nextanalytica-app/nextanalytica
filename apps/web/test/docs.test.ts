/**
 * The docs (docs/superpowers/specs/2026-11-17-docs-design.md): MDX pages under
 * contents/docs, the sidebar in src/navs/index.ts, snippets in _snippets/, and references generated from the code.
 * These tests are the docs' contract with the code.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DERIVED, DIMENSION_KEYS, METRICS } from "@nextanalytica/data/catalog";
import { CLOUD_SOURCES, SOURCES } from "@nextanalytica/core/sources";
import { IN_CLOUD } from "@nextanalytica/core/features";
import { BUILTIN_SKILLS } from "@nextanalytica/core/skills";
import { METER_IDS, METER_INFO as METERS, TRIAL_DAYS } from "@nextanalytica/core/meters";
import TOOL_LIST from "../src/lib/mcp-tools.json";
import { CHANGES } from "../src/lib/legal.ts";
import { agentPages, llmsTxt, METER_WHAT, OPEN_SOURCES, REVIEW_SOURCES } from "../src/lib/site.ts";
import { CURSOR_INSTALL } from "../src/lib/tag.ts";
import { AD_ACCOUNT_NOTE } from "@nextanalytica/core/meters";
import { DOC_FILES, handWritten, parseDoc, slugOf, withSnippets } from "../src/docs/content.ts";
import { allDocs, checkUnique, docsFiles, docsLlmsSection } from "../src/docs/index.ts";
import { docHtml } from "../src/docs/layout.ts";
import { docMarkdown, renderMarkdown } from "../src/docs/render.ts";
import { HIDDEN_TOOLS, mcpToolsPage } from "../src/docs/gen/mcp-tools.ts";
import { CLOUD_CONNECTORS, CLOUD_NOTE, CLOUD_PAGES, CLOUD_TOOLS } from "../src/docs/gen/cloud.ts";
import { metricsPage } from "../src/docs/gen/metrics.ts";
import { changelogPage } from "../src/docs/gen/changelog.ts";
import { DOC_SOURCES, sourcesRefPage } from "../src/docs/gen/sources.ts";
import { scheduleWords } from "../src/docs/gen/skills.ts";
import { docsMenu, navPages } from "../src/navs/index.ts";

const SHELL = `<!doctype html><html><head><title>nextanalytica</title></head><body><div id="root"></div></body></html>`;
const unescape = (s: string) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const h2s = (s: string, re: RegExp) => [...s.matchAll(re)].map(m => unescape(m[1]!.replace(/<[^>]+>/g, "").replace(/`/g, "").trim()));
const read = (f: string) => readFileSync(fileURLToPath(new URL(`../../../${f}`, import.meta.url)), "utf8");
const all = allDocs();
const page = (path: string) => all.find(p => p.path === path)!;

describe("pages under contents/docs", () => {
  it("a page's address is its path; an index.mdx is its folder", () => {
    expect([slugOf("index.mdx"), slugOf("skills/index.mdx"), slugOf("model-context-protocol/codex.mdx")]).toEqual(["", "skills", "model-context-protocol/codex"]);
    expect(page("/docs").md).toBe("/docs.md");
    expect(page("/docs/model-context-protocol").md).toBe("/docs/model-context-protocol.md");
  });
  it("needs a title and a description, and names the file when one is missing", () => {
    expect(() => parseDoc("x.mdx", "---\ntitle: T\n---\nB")).toThrow("x.mdx: missing description");
    expect(() => parseDoc("x.mdx", "No front matter.")).toThrow("x.mdx: missing front matter");
  });
  it("places snippets, in the HTML and the .md alike, and refuses an unknown one", () => {
    const files = { "a/_snippets/s.mdx": "Shared **text**.", "a/p.mdx": "" };
    expect(withSnippets("a/p.mdx", 'import S from "./_snippets/s.mdx"\n\nBefore.\n\n<S />\n', files).trim()).toBe("Before.\n\nShared **text**.");
    expect(() => withSnippets("a/p.mdx", 'import S from "./_snippets/none.mdx"\n<S />', files)).toThrow("a/p.mdx: no snippet a/_snippets/none.mdx");
    expect(() => parseDoc("a/p.mdx", '---\ntitle: T\ndescription: D.\n---\nimport X from "components/X"\n<X />', files)).toThrow("only snippets");
    const vscode = page("/docs/model-context-protocol/vscode");
    expect(vscode.body).toContain("## What's next");
    expect(docMarkdown(vscode)).toContain("We test Claude Code, the Claude app and Codex ourselves");
  });
  it("a slug defined twice stops the build with its name", () => {
    const p = all[1]!;
    expect(() => checkUnique([p, { ...p }])).toThrow(`${p.slug}: defined twice`);
  });
  it("every snippet file is used, and snippets never become pages", () => {
    const snippets = Object.keys(DOC_FILES).filter(f => f.includes("_snippets/") && f.endsWith(".mdx"));
    expect(handWritten().some(p => p.slug.includes("_snippets"))).toBe(false);
    const sources = Object.entries(DOC_FILES).filter(([f]) => !f.includes("_snippets/")).map(([, raw]) => raw).join("\n") + read("apps/web/src/docs/gen/mcp-tools.ts");
    for (const s of snippets) expect(sources, s).toContain(s.split("/").pop()!);
  });
});

describe("the navigation (src/navs/index.ts)", () => {
  const nav = navPages(), paths = new Set(all.map(p => p.path));
  it("every item points at a page", () => {
    for (const n of nav) expect(paths.has(n.url), n.url).toBe(true);
  });
  it("every page is in the navigation, once", () => {
    const urls = nav.map(n => n.url);
    for (const p of all) expect(urls.filter(u => u === p.path), p.path).toHaveLength(1);
  });
  it("has three tabs, Documentation's sections in their order, and Get started first", () => {
    expect(docsMenu.children!.map(t => t.name)).toEqual(["Documentation", "Guides", "Reference"]);
    expect(docsMenu.children![0]!.children!.map(s => s.name)).toEqual(["Get started", "Tracking", "Sources", "Your agent (MCP)", "Skills", "Data and privacy"]);
    expect(nav[0]).toMatchObject({ url: "/docs", group: "Get started", tab: "Documentation" });
    expect(nav.find(n => n.url === "/docs/skills/security")).toMatchObject({ group: "Skills", sub: "Setup" });
  });
});

describe("rendering", () => {
  it("every page's HTML has the same H2s as its markdown", () => {
    for (const p of all) expect(h2s(docHtml(p, all), /<h2[^>]*>([\s\S]*?)<\/h2>/g), p.path).toEqual(h2s(docMarkdown(p), /^## (.+)$/gm));
  });
  it("every On this page link lands on a heading id of the same page", () => {
    for (const p of all) {
      const html = docHtml(p, all), ids = new Set([...html.matchAll(/ id="([^"]+)"/g)].map(m => m[1]));
      for (const m of (html.split('<aside class="dtoc">')[1] ?? "").matchAll(/href="#([^"]+)"/g)) expect(ids.has(m[1]), `${p.path} #${m[1]}`).toBe(true);
    }
  });
  it("renders callouts, titled code blocks and clean heading ids", () => {
    expect(renderMarkdown("> **Note:** Kept 30 days.")).toContain('class="callout note"');
    expect(renderMarkdown("> **Warning:** Gone for good.")).toContain('class="callout warning"');
    expect(renderMarkdown('```html title="index.html"\n<p>x</p>\n```')).toMatch(/class="codetitle">index\.html<\/div>[\s\S]*&lt;p&gt;x&lt;\/p&gt;/);
    expect(renderMarkdown("## Add the tag")).toContain('<h2 id="add-the-tag">');
    expect(renderMarkdown("## Tag your ads' links")).toContain('id="tag-your-ads-links"');
  });
  it("a page's HTML holds its title, description, canonical address and markdown link; its sidebar marks it", () => {
    const p = page("/docs/model-context-protocol/codex"), html = docHtml(p, all);
    expect(html).toContain("<title>Add an analytics MCP server to Codex | nextanalytica</title>");
    // the stylesheet's address carries its content's hash, so a cached old one is never served with new pages
    expect(html).toMatch(/<link rel="stylesheet" href="\/docs\/docs\.css\?v=[0-9a-z]+">/);
    expect(html).toContain('<link rel="canonical" href="https://nextanalytica.app/docs/model-context-protocol/codex">');
    expect(html).toContain('<link rel="alternate" type="text/markdown" href="/docs/model-context-protocol/codex.md">');
    // the sidebar: one accordion per section, the page's own open, the rest closed; groups inside as labels
    expect(html).toMatch(/<details class="ssec" open><summary>Your agent \(MCP\)<\/summary>[\s\S]*<div class="ssub">Code editors<\/div>[\s\S]*<a href="\/docs\/model-context-protocol\/codex" class="on"/);
    expect(html).toMatch(/<details class="ssec"><summary>Skills<\/summary>/);
  });
  it("nests a page's children in an accordion of their own, open on any of them", () => {
    const html = docHtml(page("/docs/skills/pocket-guide/form-drop-off"), all);
    expect(html).toMatch(/<details class="ssec" open><summary>Skills<\/summary>[\s\S]*<div class="ssub">Learn<\/div>[\s\S]*<details class="sitem" open><summary><a href="\/docs\/skills\/pocket-guide">Pocket guide<\/a><\/summary>[\s\S]*<a href="\/docs\/skills\/pocket-guide\/form-drop-off" class="sub on"/);
    expect(docHtml(page("/docs/skills"), all)).toMatch(/<details class="sitem"><summary><a href="\/docs\/skills\/pocket-guide">/);
  });
  it("the markdown copy opens with the docs hint, then the title and the description", () => {
    const md = docMarkdown(page("/docs"));
    expect(md.split("\n")[0]).toBe("> AI agents: this is one page of nextanalytica's docs. The full index for agents: https://nextanalytica.app/llms.txt");
    expect(md).toContain("# Introduction\n\n> ");
  });
});

describe("the page actions menu", () => {
  const html = docHtml(page("/docs/model-context-protocol/codex"), all);
  it("a Copy page button beside a menu of actions, with the agent installs below", () => {
    expect(html).toMatch(/<div class="pacts">[\s\S]*<button[^>]*data-copy="\/docs\/model-context-protocol\/codex\.md"[\s\S]*<details class="pmenu">/);
    // two groups, one job each: this page, then connecting your agent, every item with one verb
    expect([...html.matchAll(/<span class="pt">([^<]+)<\/span>/g)].map(m => m[1])).toEqual(["Copy as Markdown", "View as Markdown", "Open in ChatGPT", "Open in Claude", "Add to Claude Code", "Add to Cursor", "Add to VS Code"]);
    expect(html).toContain('<div class="plabel">Connect your agent</div>');
  });
  it("copies the real install command, and installs in Cursor and VS Code by their own deeplinks", () => {
    expect(html).toContain('data-text="claude mcp add --transport http nextanalytica https://mcp.nextanalytica.app/mcp"');
    const cfg = Buffer.from(JSON.stringify({ url: "https://mcp.nextanalytica.app/mcp" })).toString("base64");
    expect(html).toContain(`href="cursor://anysphere.cursor-deeplink/mcp/install?name=nextanalytica&amp;config=${cfg}"`);
    expect(html).toContain(`href="vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: "nextanalytica", type: "http", url: "https://mcp.nextanalytica.app/mcp" }))}"`);
  });
});

describe("the frame", () => {
  const html = docHtml(page("/docs/tracking"), all);
  it("logo over the sidebar, tabs with icons over the content, Sign in and Get started on the right", () => {
    expect(html).toMatch(/<header class="dtop"><a class="dlogo"[\s\S]*<nav class="dtabs"><a href="\/docs" class="on"><svg[\s\S]*Documentation<\/a>/);
    expect(html).toMatch(/<div class="dtopr"><a class="dsign" href="https:\/\/dash\.nextanalytica\.app">Sign in<\/a><a class="dstart" href="https:\/\/dash\.nextanalytica\.app">Get started<\/a><\/div>/);
  });
  it("a search box over the sidebar that filters its pages, and the page on a card with On this page", () => {
    expect(html).toMatch(/<nav class="dside"[^>]*><div class="dtools"><div class="dfind"><input type="search" placeholder="Search…" data-find/);
    expect(html).toMatch(/<div class="dcard"><main class="dmain">[\s\S]*<aside class="dtoc">/);
  });
});

describe("the end of every page", () => {
  const p = page("/docs/model-context-protocol/codex"), html = docHtml(p, all);
  const foot = html.split('<footer class="dfoot">')[1] ?? "";
  it("lists related pages: the others in its section, each with its one line", () => {
    expect(foot).toContain('<div class="fh">Related</div>');
    expect(foot).toContain(`<a href="/docs/model-context-protocol/cursor">Cursor</a>: ${page("/docs/model-context-protocol/cursor").description}`);
    expect(foot).not.toContain('<a href="/docs/model-context-protocol/codex">');
  });
  it("asks Still have questions? with a box that opens Claude about this page", () => {
    expect(foot).toMatch(/<div class="fh">Still have questions\?<\/div>[\s\S]*<form class="fask" action="https:\/\/claude\.ai\/new" method="get" target="_blank" data-page="https:\/\/nextanalytica\.app\/docs\/model-context-protocol\/codex\.md">/);
  });
  it("asks Was this page useful?, and sends the answer as our own tag's event", () => {
    expect(foot).toMatch(/<div class="fh">Was this page useful\?<\/div>[\s\S]*data-useful="yes"[\s\S]*Helpful[\s\S]*data-useful="no"[\s\S]*Could be better/);
    expect(html).toContain('track("docs_feedback"');
    expect(html).toMatch(/na\.src = "https:\/\/t\.nextanalytica\.app\/t\.js"/);
  });
});

describe("search (SEO and GEO)", () => {
  const titleOf = (h: string) => /<title>([^<]*)<\/title>/.exec(h)![1]!.replace(/&amp;/g, "&");
  it("every page's title says what people search for, in 60 characters, and no two are alike", () => {
    const titles = all.map(p => titleOf(docHtml(p, all)));
    for (const [i, t] of titles.entries()) expect(t.length, `${all[i]!.path}: ${t}`).toBeLessThanOrEqual(60);
    expect(new Set(titles).size).toBe(titles.length);
    expect(titleOf(docHtml(page("/docs/model-context-protocol/codex"), all))).toMatch(/MCP server/);
    expect(titleOf(docHtml(page("/docs/tracking/cookieless-and-consent"), all))).toMatch(/[Cc]ookieless analytics/);
  });
  it("every description is a full sentence of 100 to 160 characters", () => {
    for (const p of all) expect(p.description.length, p.path).toBeGreaterThanOrEqual(100);
  });
  it("a real favicon Google can show, and the site's own links in every page's footer", () => {
    const html = docHtml(page("/docs/tracking"), all);
    expect(html).toContain('<link rel="icon" href="/favicon.ico" sizes="48x48">');
    expect(html).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png">');
    // the footer the site has everywhere: Docs, Changes, and the legal pages in one Legal menu
    const foot = html.slice(html.indexOf('<nav class="fsite"'));
    for (const l of ["/", "/docs", "/changes"]) expect(foot).toMatch(new RegExp(`<a (class="\\w+" )?href="${l}">`));
    expect(foot).toContain("<summary>Legal");
    expect([...foot.matchAll(/<a class="pitem" href="(\/[a-z]+)">/g)].map(m => m[1])).toEqual(["/security", "/privacy", "/terms", "/subprocessors"]);
  });
  it("breadcrumbs and article data on every page; FAQ data where the page is questions and answers", () => {
    const ld = (h: string) => [...h.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(m => JSON.parse(m[1]!));
    const codex = ld(docHtml(page("/docs/model-context-protocol/codex"), all));
    expect(codex.find(x => x["@type"] === "BreadcrumbList").itemListElement.map((i: { name: string }) => i.name)).toEqual(["Docs", "Your agent (MCP)", "Codex"]);
    expect(codex.find(x => x["@type"] === "TechArticle")).toMatchObject({ headline: "Codex", dateModified: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) });
    const faq = ld(docHtml(page("/docs/model-context-protocol/faq"), all)).find(x => x["@type"] === "FAQPage");
    expect(faq.mainEntity.length).toBeGreaterThanOrEqual(5);
    expect(faq.mainEntity[0]).toMatchObject({ "@type": "Question", name: expect.stringMatching(/\?$/), acceptedAnswer: { "@type": "Answer", text: expect.any(String) } });
  });
  it("each page shows when it was last updated, from git; updated.json is in step with git", async () => {
    const html = docHtml(page("/docs/tracking"), all);
    expect(html).toMatch(/<p class="dupd">Updated <time datetime="\d{4}-\d\d-\d\d">/);
    const { execSync } = await import("node:child_process");
    // @ts-expect-error: a plain .mjs script, shared with scripts/docs-dates.mjs
    const { docsGitDates } = await import("../../../scripts/docs-git-dates.mjs");
    const dates = JSON.parse(read("contents/docs/updated.json")) as Record<string, string>;
    const files = Object.keys(DOC_FILES).filter(f => !f.includes("_snippets/"));
    expect(Object.keys(dates).sort()).toEqual(files.sort());
    let git = true; try { execSync("git rev-parse --git-dir", { stdio: "ignore" }); } catch { git = false; }
    // the public copy's history is one sync commit after another, so its dates say when a page was synced, not changed
    if (existsSync(new URL("../../../.public-copy", import.meta.url))) git = false;
    if (git) {
      const fromGit = docsGitDates(fileURLToPath(new URL("../../../", import.meta.url))) as Record<string, string>;
      for (const f of files) if (fromGit[f]) expect(dates[f], `${f}: run node scripts/docs-dates.mjs`).toBe(fromGit[f]);
    }
  }); // one git log for every page (scripts/docs-git-dates.mjs), not one per page
});

describe("the words", () => {
  it("keep the house rules: no ·, no 'your AI', no simply/just/easy, nothing hidden, no real-looking key", () => {
    for (const p of all) {
      const md = docMarkdown(p);
      expect(md, p.path).not.toMatch(/·|\byour AI\b|\bsimply\b|\bjust\b|\beas(y|ily)\b|<details/i);
      expect(md, p.path).not.toMatch(/\bna_(key_)?[A-Za-z0-9]{12,}/);
    }
  });
  it("every page has a description under 160 characters", () => {
    for (const p of all) expect(p.description.length, p.path).toBeLessThan(160);
  });
  it("links to docs are /docs paths that exist, and every #fragment is on its page", () => {
    const byPath = new Map(all.flatMap(p => [[p.path, p], [p.md, p]] as const));
    for (const p of all) {
      expect(p.body, p.path).not.toMatch(/\]\(https:\/\/nextanalytica\.app\/docs/);
      for (const m of p.body.matchAll(/\]\((\/docs[^)#\s]*)(?:#([^)\s]+))?\)/g)) {
        const target = byPath.get(m[1]!);
        expect(target, `${p.path} links ${m[1]}`).toBeDefined();
        if (m[2]) expect(new Set([...docHtml(target!, all).matchAll(/ id="([^"]+)"/g)].map(x => x[1])).has(m[2]), `${p.path} → ${m[1]}#${m[2]}`).toBe(true);
      }
    }
  });
  it("the IP address and Do Not Track are described as the edge handles them", () => {
    expect(docMarkdown(page("/docs/tracking"))).toContain("visitor code");
    expect(docMarkdown(page("/docs/tracking/cookieless-and-consent"))).toContain("Do Not Track");
    expect(docMarkdown(page("/docs/troubleshooting"))).toContain("Do Not Track");
  });
});

describe("React Native and Expo", () => {
  const rn = () => docMarkdown(page("/docs/tracking/react-native"));
  it("is in the navigation, and names add_app, apiHosts and the release form", () => {
    expect(navPages().some(n => n.url === "/docs/tracking/react-native")).toBe(true);
    for (const w of ["add_app", "apiHosts", "1.4.0+57", ".ota-", "consent("]) expect(rn(), w).toContain(w);
  });
  it("says visitors before consent are approximate in apps, and what is coming", () => {
    expect(rn()).toContain("approximate");
    expect(rn()).toContain("coming");
    expect(docMarkdown(page("/docs/tracking"))).toContain("approximate");
  });
});

describe("references generated from the code", () => {
  it("MCP tools: every listed tool has examples and a section; the run plumbing and old names don't", () => {
    const listed = TOOL_LIST.tools.filter(t => !HIDDEN_TOOLS.includes(t.name) && !t.description.startsWith("The old name")).map(t => t.name);
    const examples = DOC_FILES["model-context-protocol/_snippets/tool-examples.mdx"] ?? "";
    expect(new Set([...examples.matchAll(/^## (\S+)$/gm)].map(m => m[1]))).toEqual(new Set(listed));
    const body = mcpToolsPage().body;
    expect([...body.matchAll(/^## `?([a-z_]+)`?$/gm)].map(m => m[1])).toEqual(listed);
    const section = (n: string) => body.split(/^## /m).find(s => s.startsWith(`\`${n}\``))!;
    expect(section("get_tag")).toMatch(/\| `project` \| string \| Yes \|/);
    expect(section("list_projects")).toContain("No arguments.");
    expect(section("forget_person")).toContain("> **Warning:**");
    expect(section("remember")).toContain("Changes data");
  });
  it("cloud-only tools: every name is a real tool, and the reference says so on each one it lists", () => {
    const names = TOOL_LIST.tools.map(t => t.name);
    for (const n of CLOUD_TOOLS) expect(names, n).toContain(n);
    const body = mcpToolsPage().body, section = (n: string) => body.split(/^## /m).find(s => s.startsWith(`\`${n}\``));
    for (const n of names.filter(x => section(x))) expect(section(n)!.includes(CLOUD_NOTE), n).toBe(CLOUD_TOOLS.includes(n));
    expect(section("set_survey")).toContain(CLOUD_NOTE);
  });
  it("cloud-only sources: each one's page and its row in the reference say so, from CLOUD_SOURCES; the others don't", () => {
    for (const k of DOC_SOURCES) {
      expect(page(`/docs/sources/${k}`).body.includes(CLOUD_NOTE), k).toBe(CLOUD_SOURCES.includes(k));
      const row = sourcesRefPage().body.split("\n").find(l => l.includes(`(/docs/sources/${k})`) && l.startsWith("|"));
      if (row) expect(row.trimEnd().endsWith("| Cloud |"), k).toBe(CLOUD_SOURCES.includes(k));
    }
    expect(CLOUD_SOURCES.filter(k => DOC_SOURCES.includes(k)).length).toBeGreaterThan(0);
    expect(sourcesRefPage().body).toContain(IN_CLOUD);
  });
  it("cloud-only features: the page of each one carries the note, once", () => {
    for (const slug of CLOUD_PAGES) expect(page(`/docs/${slug}`).body.split(CLOUD_NOTE).length - 1, slug).toBe(1);
    const connectors = page("/docs/skills/connectors").body;
    for (const n of CLOUD_CONNECTORS) expect(connectors, n).toContain(n);
    expect(connectors).toContain("available in nextanalytica Cloud");
  });
  it("metrics: a row per metric, derived metric and dimension", () => {
    const body = metricsPage().body;
    for (const m of METRICS) expect(body, m.key).toContain(`| \`${m.key}\` |`);
    for (const k of Object.keys(DERIVED)) expect(body, k).toContain(`| \`${k}\` |`);
    for (const d of DIMENSION_KEYS) expect(body, d).toContain(`| \`${d}\` |`);
  });
  it("sources: every source open in production has a page with its generated head; every key source is open", () => {
    const files = Object.keys(DOC_FILES).filter(f => /^sources\/[\w-]+\.mdx$/.test(f) && !f.endsWith("index.mdx")).map(f => f.slice(8, -4));
    expect(new Set(files)).toEqual(new Set(DOC_SOURCES));
    for (const s of SOURCES.filter(x => x.signIn === "key")) expect(DOC_SOURCES, s.kind).toContain(s.kind);
    expect(page("/docs/sources/odoo").body).toMatch(/^## What we read[\s\S]*## How it connects[\s\S]*Odoo address[\s\S]*## Requirements/);
    for (const k of DOC_SOURCES) expect(sourcesRefPage().body).toContain(`(/docs/sources/${k})`);
  });
  it("sources in a vendor's review have their page (reviewers read it), which says they aren't open yet", () => {
    expect(REVIEW_SOURCES).toEqual(["gads", "meta"]);
    for (const k of REVIEW_SOURCES) {
      expect(DOC_SOURCES, k).toContain(k);
      expect(OPEN_SOURCES, k).not.toContain(k);
      expect(page(`/docs/sources/${k}`).body, k).toMatch(/^## What we read[\s\S]*## How it connects[\s\S]*> \*\*Note:\*\* .* isn't open in nextanalytica yet/);
    }
    for (const k of OPEN_SOURCES) expect(page(`/docs/sources/${k}`).body, k).not.toMatch(/isn't open in nextanalytica yet/);
    expect(page("/docs/sources/meta").body).toMatch(/sign in with Facebook[\s\S]*`ads_read`/);
    // the table is what connects today; the ones in review are named under it
    expect(sourcesRefPage().body).not.toMatch(/^\| \[(Google|Meta) Ads\]/m);
    expect(sourcesRefPage().body).toMatch(/In review: \[Google Ads\]\(\/docs\/sources\/gads\) and \[Meta Ads\]\(\/docs\/sources\/meta\)/);
  });
  it("Stripe is open, with the restricted key and the one permission it needs", () => {
    expect(OPEN_SOURCES).toContain("stripe");
    expect(page("/docs/sources/stripe").body).toMatch(/## How it connects[\s\S]*paste your restricted key[\s\S]*Charges and Refunds[\s\S]*\*\*Read\*\*/);
    expect(sourcesRefPage().body).toMatch(/\| \[Stripe\]\(\/docs\/sources\/stripe\) \| Revenue & CRM \| Restricted key \|/);
  });
  it("changelog: a section per release, newest first", () => {
    expect([...changelogPage().body.matchAll(/^## (.+)$/gm)].map(m => m[1])).toEqual(CHANGES.map(([v, d]) => `${v}, ${d}`));
  });
  it("built-in skills: the schedule they really get, what they need, and a pocket-guide chapter each", () => {
    expect([scheduleWords("0 6 * * *"), scheduleWords("0 7 * * 1"), scheduleWords(null)]).toEqual(["Every day, 06:00", "Mondays, 07:00", "When you ask"]);
    const body = page("/docs/skills/built-in").body;
    for (const s of BUILTIN_SKILLS) {
      expect(body).toContain(`| ${s.description} | ${scheduleWords(s.schedule)} | ${s.needs ?? "The tag"} |`);
      expect(page(`/docs/skills/pocket-guide/${s.slug}`).body).toContain(s.body.trim().split("\n")[0]!);
    }
  });
  it("tag API: exactly the methods of window.nextanalytica and the attributes the line reads", () => {
    const body = page("/docs/reference/tag-api").body;
    const api = /type Api = \{([\s\S]*?)\n\};/.exec(read("packages/tracker/src/browser.ts"))![1]!;
    expect([...body.matchAll(/^## `window\.nextanalytica\.(\w+)\(/gm)].map(m => m[1])).toEqual([...api.matchAll(/^\s+(\w+)\(/gm)].map(m => m[1]));
    const kebab = (s: string) => s.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`);
    const fromDataset = [...read("packages/tracker/src/browser.ts").matchAll(/dataset\.(\w+)|\bd\.(\w+)/g)].map(m => (m[1] ?? m[2])!);
    const fromLine = [...(/LineAttrs = \{([^}]*)\}/.exec(read("packages/tracker/src/config.ts"))![1]!).matchAll(/(\w+)\?:/g)].map(m => m[1]!);
    expect(new Set([...body.matchAll(/^\| `(data-[a-z-]+)` \|/gm)].map(m => m[1]))).toEqual(new Set([...fromDataset, ...fromLine].map(a => `data-${kebab(a)}`)));
  });
});

describe("the site build", () => {
  it("writes docs/index.html, docs.md, a page and a copy for every other page, and the stylesheet", () => {
    const files = docsFiles().map(f => f.path);
    expect(files).toEqual(expect.arrayContaining(["docs/index.html", "docs.md", "docs/docs.css"]));
    for (const p of all.filter(x => x.slug)) expect(files).toEqual(expect.arrayContaining([`docs/${p.slug}/index.html`, `docs/${p.slug}.md`]));
  });
  it("llms.txt lists every docs page, the sitemap has every page, no file twice", async () => {
    const { buildFiles } = await import("../src/docs/build.ts");
    const built = buildFiles(SHELL), files = built.map(f => f.path);
    expect(new Set(files).size).toBe(files.length);
    const llms = built.find(f => f.path === "llms.txt")!.body, map = built.find(f => f.path === "sitemap.xml")!.body;
    for (const p of all) { expect(llms).toContain(`https://nextanalytica.app${p.md}`); expect(map).toContain(`<loc>https://nextanalytica.app${p.path}</loc>`); }
    expect(docsLlmsSection()[0]).toBe("## Docs");
  });
  it("the client app's public pages don't pull in the docs renderer", () => {
    expect(read("apps/web/src/lib/site.ts")).not.toMatch(/from "\.\.\/docs\//);
  });
  it("llms.txt's instructions point agents at the docs, and setup.md promises no Tracking switch", () => {
    const instr = llmsTxt().split("## Instructions for AI agents")[1]!.split("\n## ")[0]!;
    expect(instr).toContain("https://nextanalytica.app/docs/getting-started/quickstart.md");
    expect(instr).toContain("https://nextanalytica.app/docs/model-context-protocol/tools.md");
    expect(JSON.stringify(agentPages().find(p => p.path === "/setup")!.blocks)).not.toContain("switch on reading it in Tracking");
  });
});

describe("check your work page", () => {
  const url = "/docs/model-context-protocol/check-your-work";
  it("is in the nav, names the three tools and the tag's release line", () => {
    expect(navPages().map(p => p.url)).toContain(url);
    const text = read("contents/docs/model-context-protocol/check-your-work.mdx");
    expect(page(url).md).toBeTruthy();
    for (const t of ["dev_report", "check_release", "mark_release", "data-release"]) expect(text, t).toContain(t);
    expect(read("contents/docs/reference/tag-api.mdx")).toContain("`data-release`");
    for (const v of ["VITE_VERCEL_GIT_COMMIT_SHA", "NUXT_ENV_VERCEL_GIT_COMMIT_SHA", "VITE_COMMIT_SHA=$COMMIT_REF npm run build"]) expect(text, v).toContain(v);
  });
  it("the tool examples have a section for each of the three tools", () => {
    const ex = read("contents/docs/model-context-protocol/_snippets/tool-examples.mdx");
    for (const t of ["dev_report", "check_release", "mark_release"]) expect(ex, t).toContain(`## ${t}\n`);
  });
});

describe("server events", () => {
  it("the server events docs say to send ts, as the edge keeps it", () => {
    const rev = read("contents/docs/learn/revenue-tracking.mdx"), custom = read("contents/docs/tracking/custom-events.mdx");
    for (const t of ["is stored once", "Without `ts`", "more than a day", "Send each order once"]) expect(rev, t).toContain(t);
    expect(custom).toContain("a request your server sends again is stored once");
    expect(custom).toContain("Send each order once");
  });
});

describe("the doors: one short way in per agent, all ending in the server's instructions", () => {
  const SENTENCE = "Use nextanalytica's MCP server and follow its instructions";
  it("the agent setup page is in the nav, and the three client pages link to it", () => {
    expect(navPages().map(p => p.url)).toContain("/docs/model-context-protocol/agent-setup");
    expect(page("/docs/model-context-protocol/agent-setup")).toBeTruthy();
    for (const c of ["claude-code", "cursor", "codex"]) expect(page(`/docs/model-context-protocol/${c}`).md, c).toBeTruthy();
  });
  it("the plugin's skill, the Cursor rule and the Codex block say the same sentence", () => {
    const skill = read("plugins/claude-code/nextanalytica/skills/add-analytics/SKILL.md");
    expect(skill).toMatch(/^---\nname: add-analytics\ndescription: Use when building or deploying a website or web app/);
    for (const text of [skill, read("contents/docs/model-context-protocol/cursor.mdx"), read("contents/docs/model-context-protocol/codex.mdx")]) expect(text).toContain(SENTENCE);
  });
  it("the plugin's files list one plugin, and the marketplace points at it", () => {
    const market = JSON.parse(read("plugins/claude-code/.claude-plugin/marketplace.json")), plugin = JSON.parse(read("plugins/claude-code/nextanalytica/.claude-plugin/plugin.json"));
    expect(plugin.name).toBe("nextanalytica");
    expect(market.plugins).toEqual([expect.objectContaining({ name: "nextanalytica", source: "./nextanalytica" })]);
  });
  it("Cursor's page links the same install deeplink as the page menu", () => {
    expect(read("contents/docs/model-context-protocol/cursor.mdx")).toContain(`(${CURSOR_INSTALL})`);
  });
  it("the agent setup page names every setup tool, the development hosts and the limit, as the code has them", () => {
    const md = page("/docs/model-context-protocol/agent-setup").md;
    const text = read("contents/docs/model-context-protocol/agent-setup.mdx");
    for (const t of ["create_project", "add_domain", "make_server_key", "go_live", "check_setup"]) expect(text, t).toContain(`\`${t}\``);
    for (const h of ["localhost", "127.0.0.1", "[::1]", "*.localhost", "*.test", "*.app.github.dev", "*.stackblitz.io", "*.webcontainer.io", "*.gitpod.io", "*.ngrok-free.app", "*.ngrok.io", "*.ngrok.app", "10.*", "192.168.*", "172.16.* to 172.31.*"]) expect(text, h).toContain(h);
    expect(text).toContain("You own 20 projects. Delete one you no longer use first.");
    // the page names no wizard command (get_tag hands the agent the exact one), and quotes check_setup as it is
    expect(text).not.toMatch(/@nextanalytica\/wizard/);
    const installed = "Key checked, not yet seen in a browser: open the local page, or ask the person to.";
    expect(read("apps/mcp/src/setup-tools.ts")).toContain(installed);
    expect(text).toContain(installed);
    expect(md).toBeTruthy();
  });
  it("names the tag_key field only for the tools that return it, and no secret but make_server_key's", () => {
    const text = read("contents/docs/model-context-protocol/agent-setup.mdx");
    const line = text.split("\n").find(l => l.includes("`tag_key`"))!;
    for (const t of ["create_project", "add_domain", "go_live"]) expect(line, t).toContain(`\`${t}\``);
    for (const t of ["get_tag", "check_setup", "make_server_key"]) expect(line.split("`tag_key`")[0]!.split("return the project")[0], t).not.toContain(`\`${t}\` return`);
    expect(text.match(/`tag_key`/g)).toHaveLength(1);
    const tools = read("apps/mcp/src/setup-tools.ts"), tags = read("apps/mcp/src/tools.ts");
    expect(tools).toContain("tag_key: p.token");
    expect(tags.slice(tags.indexOf('registerTool("get_tag"'), tags.indexOf('registerTool("set_conversions"'))).not.toContain("tag_key");
  });
});

describe("plans (usage pricing 2026-12-05)", () => {
  const plans = page("/docs/getting-started/plans");
  it("names each meter's free part as METERS has it, what an ad account is, and the trial's length", () => {
    for (const m of METER_IDS) expect(plans.body, m).toContain(`**${METERS[m].free.toLocaleString("en-US")}**`);
    expect(plans.body).toContain(AD_ACCOUNT_NOTE);
    expect(plans.body).toContain(`**${TRIAL_DAYS}-day**`);
    expect(plans.body).toContain("During the beta");
    // the same words as the pricing page for what an event is, and no time zone named for the month
    expect(plans.body).toContain(METER_WHAT.events[0]!.toUpperCase() + METER_WHAT.events.slice(1));
    expect(plans.body).not.toMatch(/UTC|never count against/);
    expect(plans.body).toContain("Events never start it");
    expect(plans.body).not.toMatch(/go past a free part|reaches past|while the project has no card/);
    expect(plans.body).toContain("Events are never stopped. To go past the free orders, ad account or scheduled runs, add a card");
    expect(plans.body).toContain("The first time a project needs more than its free orders, ad account or scheduled runs");
    expect(plans.body).toContain("while the project is on Free");
    expect(plans.body.split("\n").filter(l => l.startsWith("## "))).toEqual(["## What is free?", "## What changes when you add a card?", "## How do spending limits work?",
      "## What happens past a free part?", "## How does the trial work?", "## Who can change a project's plan?", "## What happens when a card is removed?",
      "## Do projects from before plans keep their features?", "## Which features are available in nextanalytica Cloud?", "## Next steps"]);
  });
  it("no page names Business or Studio as a plan, or a price of ours", () => {
    for (const p of all.filter(p => p.body.includes("/docs/getting-started/plans") || p === plans)) {
      expect(p.body + p.description, p.path).not.toMatch(/Business plan|\bBusiness\b(?! context| events?)|Studio|[$€]\d/);
    }
    expect(page("/docs/sources").body).toContain(`**${METERS.orders.free}** orders a month`);
    expect(page("/docs/sources").body).toContain(`**${METERS.ad_accounts.free}** connected ad account at a time`);
    expect(page("/docs/tracking/conversion-survey").body).toContain(`**${TRIAL_DAYS}-day**`);
    expect(page("/docs/skills/faq").body).toContain(`**${METERS.runs.free}** scheduled runs`);
  });
});
