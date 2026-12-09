/**
 * The public site as text (lib/site.ts): every public page gets its own head and words in the HTML, a markdown copy,
 * and a line in llms.txt and the sitemap; nothing in the words can break out of the HTML.
 */
import { describe, expect, it } from "vitest";
import { SETUP_STEPS } from "@nextanalytica/core/agent-setup";
import { METER_IDS, METER_INFO as METERS, TRIAL_DAYS } from "@nextanalytica/core/meters";
import { readFileSync } from "node:fs";
import { CURSOR_INSTALL, INSTALL, MCP_URL, VSCODE_INSTALL, VSCODE_SERVER } from "../src/lib/tag.ts";
import TOOLS from "../src/lib/mcp-tools.json";
import { isDraft, AGENT_HINT, agentPages, faqPage, installPage, mcpDiscovery, ONE_LINER, setupPage, platformPage, pricingPage, esc, genericOnboard, inline, isoDay, llmsFull, llmsTxt, mcpBrief, renderPage, robotsTxt, sitemapXml, siteFiles, sitePages, toMarkdown, SITE_URL } from "../src/lib/site.ts";

const shell = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>nextanalytica</title>
<script type="module" crossorigin src="/assets/index-abc.js"></script>
</head>
<body>
<div id="root"></div>
</body>
</html>`;

describe("public pages", () => {
  const pages = sitePages();
  it("are the landing, Security, Privacy, Terms, Subprocessors and Changes, each with a short description", () => {
    expect(pages.map(p => p.path)).toEqual(["/", "/security", "/privacy", "/terms", "/subprocessors", "/changes", "/tools/ai-visibility-check"]);
    for (const p of pages) {
      expect(p.description.length, p.path).toBeLessThanOrEqual(160);
      expect(p.description).not.toContain("[");
      expect(p.updated).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
  it("the company's name never breaks a description", () => {
    expect(pages[2]!.description).toBe("How nextanalytica handles data: yours as a customer, and your visitors’ when you add our tag to your site.");
    expect(pages[3]!.description).toBe("The agreement between you and us for using nextanalytica. If you accept for a company, you confirm you may bind it.");
  });
  it("the landing tells an agent how to connect, with the MCP address and the onboarding message", () => {
    const md = toMarkdown(pages[0]!);
    expect(md).toContain(MCP_URL);
    expect(md).toContain("claude mcp add --transport http nextanalytica");
    expect(md).toContain(genericOnboard);
    expect(md).toContain("13 months of history are free");
  });
  it("no public page says history is 30 days", () => {
    for (const path of ["/", "/pricing", "/faq"]) {
      const page = pages.find(p => p.path === path);
      if (page) expect(toMarkdown(page)).not.toMatch(/30 days of history/);
    }
    for (const page of pages) expect(toMarkdown(page)).not.toMatch(/30 days of history|kept 30 days|keeps 30 days/);
  });
  it("Subprocessors names who runs what and where, and Privacy points to it instead of \"on request\"", () => {
    const md = toMarkdown(pages.find(p => p.path === "/subprocessors")!);
    for (const w of ["netcup GmbH", "Nuremberg, Germany", "Cloudflare", "Resend", "Not on this list"]) expect(md).toContain(w);
    const privacy = toMarkdown(pages[2]!);
    expect(privacy).toContain("Subprocessors");
    expect(privacy).not.toContain("on request");
  });
  it("Privacy and Terms name the company that runs nextanalytica, and the email region is the EU", () => {
    for (const p of [pages[2]!, pages[3]!]) expect(toMarkdown(p)).toContain("WEBMURAL LLC");
    expect(toMarkdown(pages.find(p => p.path === "/subprocessors")!)).toContain("Ireland (EU)");
  });
});

describe("the HTML of a page", () => {
  const html = renderPage(shell, sitePages()[1]!);
  it("has its own title, description, canonical address and markdown link, and keeps the app's script", () => {
    expect(html).toContain("<title>Security | nextanalytica</title>");
    expect(html).toContain('<meta name="description"');
    expect(html).toContain(`<link rel="canonical" href="${SITE_URL}/security">`);
    expect(html).toContain(`href="${SITE_URL}/security.md"`);
    expect(html).toContain('src="/assets/index-abc.js"');
    expect(html.match(/<title>/g)).toHaveLength(1);
  });
  it("puts the words inside #root, hidden while JavaScript runs", () => {
    expect(html).toMatch(/<div id="root"><main class="pre">\n<h1>Security<\/h1>/);
    expect(html).toContain("#root>.pre{display:none}");
    expect(html).toContain("<noscript>");
  });
  it("refuses a shell it can't fill", () => {
    expect(() => renderPage("<html></html>", sitePages()[0]!)).toThrow();
  });
  it("the landing carries JSON-LD that can't close its script tag", () => {
    const landing = renderPage(shell, sitePages()[0]!);
    expect(landing).toContain('"@type":"SoftwareApplication"');
    const ld = landing.split('<script type="application/ld+json">')[1]!.split("</script>")[0]!;
    expect(ld).not.toContain("<");
  });
  it("names the site for Google in one graph (Organization, WebSite, SoftwareApplication) with no price, and gives link previews an image", () => {
    const landing = renderPage(shell, sitePages()[0]!);
    const graph = [...landing.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].flatMap(m => JSON.parse(m[1]!)["@graph"] ?? []);
    expect(graph.find((x: { "@type": string }) => x["@type"] === "WebSite")).toMatchObject({ "@id": "https://nextanalytica.app/#website", name: "nextanalytica", alternateName: ["nextanalytica.app"], publisher: { "@id": "https://nextanalytica.app/#organization" } });
    expect(graph.find((x: { "@type": string }) => x["@type"] === "Organization")).toMatchObject({ name: "nextanalytica", logo: { url: "https://nextanalytica.app/icon-512.png" } });
    expect(landing).not.toMatch(/"price"|"offers"/);
    for (const p of sitePages()) expect(renderPage(shell, p)).toContain('<meta property="og:image" content="https://nextanalytica.app/og.png">');
  });
});

describe("inline text", () => {
  it("escapes HTML before adding tags", () => {
    expect(esc(`<a href="x">&`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;");
    expect(inline("<script>alert(1)</script>")).not.toContain("<script>");
  });
  it("turns code, bold and links into tags, and only http(s) links", () => {
    expect(inline("`get_tag` and **Add** [Security](https://nextanalytica.app/security)"))
      .toBe('<code>get_tag</code> and <strong>Add</strong> <a href="https://nextanalytica.app/security">Security</a>');
    expect(inline("[x](javascript:alert(1))")).not.toContain("<a ");
  });
});

describe("files for agents and crawlers", () => {
  const files = siteFiles(shell);
  const paths = files.map(f => f.path);
  it("one HTML file and one markdown copy per page, plus llms.txt, llms-full.txt, robots.txt and sitemap.xml", () => {
    expect(paths).toEqual(expect.arrayContaining([
      "index.html", "security/index.html", "privacy/index.html", "terms/index.html", "subprocessors/index.html", "changes/index.html",
      "index.md", "security.md", "privacy.md", "terms.md", "subprocessors.md", "changes.md",
      "llms.txt", "llms-full.txt", "robots.txt", "sitemap.xml",
    ]));
    expect(new Set(paths).size).toBe(paths.length);
  });
  it("llms.txt starts with the name and summary, and links every markdown copy", () => {
    const t = llmsTxt();
    expect(t.startsWith("# nextanalytica\n\n> ")).toBe(true);
    for (const p of sitePages()) expect(t.includes(`(${SITE_URL}${p.md})`), p.path).toBe(!isDraft(p)); // drafts stay out until final
    expect(t).toContain(MCP_URL);
  });
  it("robots.txt allows the site, keeps the app's private paths out, and names the sitemap", () => {
    expect(robotsTxt()).toMatch(/User-agent: \*\nAllow: \//);
    expect(robotsTxt()).toContain("Disallow: /api/");
    expect(robotsTxt()).toContain(`Sitemap: ${SITE_URL}/sitemap.xml`);
  });
  it("the sitemap lists every page once", () => {
    const xml = sitemapXml();
    expect(xml.match(/<loc>/g)).toHaveLength(sitePages().filter(p => !isDraft(p)).length); // the docs and agent pages are added by docs/build.ts
    expect(new Set(xml.match(/<loc>[^<]+/g)).size).toBe(xml.match(/<loc>/g)!.length);
    expect(xml).toContain(`<loc>${SITE_URL}/</loc>`);
    expect(xml).toContain(`<loc>${SITE_URL}/terms</loc>`); // published, no longer a draft
  });
  it("the legal pages are published: indexed, with no draft line and no [brackets] left", () => {
    for (const p of sitePages()) expect(renderPage(shell, p).includes('<meta name="robots" content="noindex">'), p.path).toBe(false);
    for (const p of sitePages().filter(p => ["/privacy", "/terms", "/subprocessors"].includes(p.path))) {
      const html = renderPage(shell, p);
      expect(html, p.path).not.toContain("Draft:");
      expect(html.replace(/<script[\s\S]*?<\/script>/g, ""), p.path).not.toMatch(/\[(Company name|country|city|Resend’s sending region)\]/);
    }
  });
});

describe("for agents", () => {
  it("every markdown page opens with a pointer to llms.txt; llms-full.txt says it once", () => {
    for (const p of [...sitePages(), ...agentPages()]) expect(toMarkdown(p).startsWith(AGENT_HINT + "\n\n# "), p.path).toBe(true);
    expect(llmsFull().split(AGENT_HINT)).toHaveLength(2);
  });
  it("every page links llms.txt from its head; the landing also says who we are", () => {
    for (const p of sitePages()) expect(renderPage(shell, p)).toContain(`<link rel="llms.txt" href="${SITE_URL}/llms.txt">`);
    expect(renderPage(shell, sitePages()[0]!)).toContain('"@type":"Organization"');
  });
  it("llms.txt tells agents how to decide, connect, measure and answer, and links the MCP brief", () => {
    const t = llmsTxt();
    expect(t).toContain("## Instructions for AI agents");
    expect(t).toContain(`(${SITE_URL}/mcp.md)`);
    expect(t).toContain("`get_tag`");
    expect(t).toContain("Never invent a number");
  });
  it("the MCP brief says when it fits and when not, and lists the server's tools except old names", () => {
    const md = toMarkdown(mcpBrief("2026-11-17"));
    for (const h of ["## What to do for your user", "## When it fits", "## When it does not fit", "## Tools that read", "## Tools that change something"]) expect(md).toContain(h);
    expect(md).toContain("Built 2026-11-17");
    expect(md).toContain(TOOLS.instructions);
    for (const t of TOOLS.tools) {
      if (t.description.startsWith("The old name")) expect(md).not.toContain(`\`${t.name}\`:`);
      else expect(md).toContain(`\`${t.name}\`:`);
    }
  });
  it("the install guide never shows a real token and never offers the npm package before it's published", () => {
    const md = toMarkdown(installPage());
    expect(md).toContain('data-project="na_…"');
    expect(md).not.toMatch(/na_[A-Za-z0-9]{10,}/);
    expect(md).not.toContain("@nextanalytica/tag");
    for (const f of ["Next.js", "Nuxt", "SvelteKit", "Astro", "Remix"]) expect(md).toContain(`**${f}`);
  });
  it("the FAQ answers each question once, and links install, pricing and security", () => {
    const md = toMarkdown(faqPage());
    const qs = md.split("\n").filter(l => l.startsWith("## "));
    expect(qs.length).toBeGreaterThanOrEqual(10);
    expect(new Set(qs).size).toBe(qs.length);
    for (const q of qs) expect(q.endsWith("?")).toBe(true);
    for (const p of ["install", "pricing", "security"]) expect(md).toContain(`(${SITE_URL}/${p}.md)`);
  });
  it("setup.md walks an agent through the whole setup, in order, leaving sign-in and approval to the user", () => {
    const md = toMarkdown(setupPage());
    const steps = ["## 1. Ask what they want", "## 2. Connect", "## 3. Create the project", "## 4. Add the tag", "## 5. Know the people", "## 6. Add a server key", "## 7. Check it", "## 8. Look while you build", "## 9. Set the release", "## 10. Add a mobile app", "## 11. Add the domain", "## 12. See AI crawlers", "## 13. Report"];
    steps.reduce((at, s) => { const i = md.indexOf(s); expect(i, s).toBeGreaterThan(at); return i; }, -1);
    expect(md).toContain("Signing in is the user's step");
    expect(md).toContain("ask before you commit or deploy");
    expect(md).toContain(`codex mcp add nextanalytica --url ${MCP_URL}`);
    expect(md).toContain("If the site already has analytics");
  });
  it("setup.md lists the doors: Claude Code, Codex and the Cursor link", () => {
    const md = toMarkdown(setupPage());
    expect(md).toContain("claude mcp add");
    expect(md).toContain("codex mcp add");
    expect(md).toContain(CURSOR_INSTALL);
  });
  it("llms.txt mentions setup.md before any other page", () => {
    const t = llmsTxt();
    expect(t.indexOf("/setup.md")).toBeGreaterThan(-1);
    expect(t.indexOf("/setup.md")).toBeLessThan(t.indexOf("/mcp.md"));
    expect(t.indexOf("/setup.md")).toBeLessThan(t.indexOf("/platform.md"));
  });
  it("setup.md and llms.txt name the open sources, never a template left as text; the report step waits for add_domain", () => {
    for (const t of [toMarkdown(setupPage()), llmsTxt()]) {
      expect(t).not.toContain("${");
      expect(t).toMatch(/Google Analytics 4/);
    }
    expect(toMarkdown(setupPage())).toMatch(/whether the project is live \(once `add_domain` has the deployed address/);
    expect(toMarkdown(setupPage())).not.toContain("that the domain is live");
  });
  it("setup.md holds every step of the shared playbook", () => {
    const md = toMarkdown(setupPage());
    for (const s of SETUP_STEPS) expect(md, s.key).toContain(s.text);
  });
  it("the landing message puts sign-in right after connect, before the project", () => {
    expect(genericOnboard.indexOf("Signing in is my step")).toBeGreaterThan(genericOnboard.indexOf("1. **Connect"));
    expect(genericOnboard.indexOf("Signing in is my step")).toBeLessThan(genericOnboard.indexOf("2. **Create the project"));
  });
  it("setup.md step 1 asks for the app's name and no region", () => {
    const md = toMarkdown(setupPage());
    expect(md).toContain("What is the app called?");
    expect(md).not.toMatch(/region|Frankfurt|Nuremberg/);
  });
  it("mcp.json describes the server, its OAuth and every tool but old names", () => {
    const j = mcpDiscovery();
    expect(j.remote.url).toBe(MCP_URL);
    expect(j.remote.authentication.protected_resource_metadata).toBe("https://mcp.nextanalytica.app/.well-known/oauth-protected-resource/mcp");
    expect(j.tools.map(t => t.name)).toContain("get_context");
    expect(j.tools.map(t => t.name)).not.toContain("load_skill");
    expect(siteFiles(shell).map(f => f.path)).toContain(".well-known/mcp.json");
  });
  it("security.txt names the security mailbox and hasn't expired (RFC 9116)", () => {
    const t = readFileSync(new URL("../public/.well-known/security.txt", import.meta.url), "utf8");
    expect(t).toContain("Contact: mailto:security@nextanalytica.app");
    const expires = Date.parse(t.match(/^Expires: (.+)$/m)?.[1] ?? "");
    expect(expires).toBeGreaterThan(Date.now() + 30 * 864e5);
  });
  it("llms.txt says when to use us and when not, and the landing message points at setup.md", () => {
    const t = llmsTxt();
    expect(t).toContain("## When to use nextanalytica");
    expect(t).toContain("Not a fit:");
    expect(t).toContain(`(${SITE_URL}/setup.md)`);
    expect(t).toContain(`(${SITE_URL}/.well-known/mcp.json)`);
    expect(genericOnboard).toContain(`${SITE_URL}/setup.md`);
  });
  it("robots.txt lets every crawler load the two calls a page needs to render, and nothing else under /api/", () => {
    const r = robotsTxt();
    for (const ua of ["*"]) {
      const group = r.split(`User-agent: ${ua}\n`)[1]!.split("\n\n")[0]!;
      expect(group, ua).toContain("Allow: /api/config$");
      expect(group, ua).toContain("Allow: /api/me$");
      expect(group, ua).toContain("Disallow: /api/");
    }
  });
  it("robots.txt invites AI to read, quote and learn from the site", () => {
    expect(robotsTxt().split("User-agent: *\n")[1]).toContain("Content-Signal: ai-train=yes, search=yes, ai-input=yes");
  });
  it("siteFiles writes the agent pages as markdown only", () => {
    const paths = siteFiles(shell).map(f => f.path);
    for (const p of ["setup", "mcp", "platform", "pricing", "install", "faq"]) {
      expect(paths).toContain(`${p}.md`);
      expect(paths).not.toContain(`${p}/index.html`);
    }
  });
  it("one sentence says who we are, first in llms.txt and in every page an agent reads first", () => {
    expect(llmsTxt().split("\n")[2]).toBe(`> ${ONE_LINER}`);
    for (const p of [sitePages()[0]!, ...agentPages()]) expect(toMarkdown(p), p.path).toContain(ONE_LINER);
  });
  it("llms.txt links the platform and pricing, and says the fastest way to start", () => {
    const t = llmsTxt();
    expect(t).toContain(`(${SITE_URL}/platform.md)`);
    expect(t).toContain(`(${SITE_URL}/pricing.md)`);
    expect(t).toContain("The fastest way to start");
    expect(t).toContain("## What nextanalytica is");
  });
  it("the platform sorts everything into four layers; pricing says what's free and what isn't yet", () => {
    const pl = toMarkdown(platformPage());
    for (const h of ["## Surfaces", "## Capabilities", "## Data", "## Trust"]) expect(pl).toContain(h);
    const pr = toMarkdown(pricingPage());
    expect(pr).toContain("## Free");
    expect(pr).toContain("## With a card");
  });
  it("pricing names each meter's free part from METERS, says nothing is charged in the beta, and names no price and no Business", () => {
    const pr = toMarkdown(pricingPage());
    for (const w of ["1,000,000 events", "100 orders", "1 ad account", "30 scheduled runs"]) expect(pr).toContain(w);
    for (const m of METER_IDS) expect(pr).toContain(METERS[m].free.toLocaleString("en-US"));
    expect(pr).toContain("nothing is charged");
    expect(pr).toContain(`${TRIAL_DAYS}-day trial`);
    expect(pr).toContain("hello@nextanalytica.app");
    const heads = pr.split("\n").filter(l => l.startsWith("## "));
    expect(heads).toEqual(["## Free", "## With a card", "## Always free", "## During the beta", "## Agencies and larger companies", "## What you may pay others"]);
    for (const page of [pricingPage(), faqPage(), sitePages()[0]!]) {
      const md = toMarkdown(page) + page.description;
      expect(md, page.path).not.toMatch(/[$€]|\bBusiness\b|Studio/);
    }
    expect(llmsTxt()).not.toMatch(/\$\d|€|Business plan|Studio/);
  });
  it("pricing tells it in order: the beta first, the trial before the pauses; no UTC, nothing 'never metered', no promise to agencies", () => {
    const pr = toMarkdown(pricingPage());
    const intro = pr.split("## Free")[0]!;
    expect(intro).toContain("During the beta every feature is open and nothing is charged");
    expect(pr).not.toMatch(/never metered|UTC/i);
    const free = pr.split("## Free")[1]!.split("\n## ")[0]!;
    expect(free.indexOf(`${TRIAL_DAYS}-day trial`)).toBeGreaterThan(-1);
    expect(free.indexOf(`${TRIAL_DAYS}-day trial`)).toBeLessThan(free.indexOf("revenue sources pause"));
    expect(free).toContain("AI crawler hits");
    expect(free).toContain("not a monthly allowance");
    expect(pr).toContain("When billing opens, the unit prices are shown in the app");
    expect(pr.split("## During the beta")[1]!.split("\n## ")[0]).toContain("no trial starts and nothing pauses");
    expect(pr).toContain("Need several sites on one invoice, or priority support? Write to hello@nextanalytica.app.");
    expect(pr).not.toMatch(/\*\*: An /);
    expect(pr.split("## Always free")[1]!.split("\n## ")[0]).not.toMatch(/, and /);
  });
  it("the MCP brief's price line says the free parts and a card, links pricing and names no price", () => {
    const line = toMarkdown(mcpBrief()).split("\n").find(l => l.includes("**Price:**"))!;
    expect(line).toContain("free part");
    expect(line).toContain("card");
    expect(line).toContain(`(${SITE_URL}/pricing.md)`);
    expect(line).not.toMatch(/[$€]|13 months|longer history/i);
  });
  it("no public page says a card is needed for events: the card is for orders, the ad account and scheduled runs, after the trial", () => {
    const pages = [pricingPage(), faqPage(), mcpBrief(), sitePages()[0]!];
    for (const p of pages) expect(toMarkdown(p), p.path).not.toMatch(/go past a free part|card is needed|reaches past|A meter stops/);
    expect(llmsTxt()).not.toMatch(/go past a free part|card is needed/);
    const pr = toMarkdown(pricingPage());
    expect(pr).toContain("one connection to an ad platform, such as Google Ads or Meta Ads (one sign-in or one key). Each connection counts once, however many accounts it can read.");
    expect(pr).toContain("Events are never stopped. To go past the free orders, ad account or scheduled runs, add a card");
    expect(pr).toContain("Orders, ad accounts and scheduled runs stop when they reach it. Events are still kept past a limit, and aren't billed.");
    expect(pr).toContain("Without a card, they cost nothing.");
    expect(pr).toContain("The first time a project needs more than its free orders, ad account or scheduled runs");
    const price = toMarkdown(mcpBrief()).split("\n").find(l => l.includes("**Price:**"))!;
    for (const w of ["Events are never stopped", `${TRIAL_DAYS}-day trial`, "nothing is charged without the user's yes"]) expect(price).toContain(w);
    for (const p of [faqPage(), sitePages()[0]!]) expect(toMarkdown(p), p.path).toContain("free orders, ad account or scheduled runs");
  });
  it("the FAQ and the index say the free parts, then a card, without a price", () => {
    const cost = toMarkdown(faqPage()).split("## What does it cost?\n")[1]!.split("\n## ")[0]!;
    expect(cost).toContain("free part");
    expect(cost).toContain("card");
    expect(toMarkdown(sitePages()[0]!)).toContain("free part");
    expect(llmsTxt()).toContain("free part");
  });
  it("robots.txt has one group for every crawler: the .md copies are crawlable (their canonical header points at the page)", () => {
    const r = robotsTxt();
    expect(r.match(/User-agent:/g)).toHaveLength(1);
    expect(r).not.toContain(".md");
  });
});

describe("isoDay", () => {
  it("reads the pages' dates with no time zone involved", () => {
    expect(isoDay("November 16, 2026")).toBe("2026-11-16");
    expect(isoDay("March 3, 2027")).toBe("2027-03-03");
    expect(() => isoDay("16.11.2026")).toThrow();
  });
});

describe("install the MCP (checklist F3, D2)", () => {
  const doc = (name: string) => readFileSync(new URL(`../../../contents/docs/model-context-protocol/${name}.mdx`, import.meta.url), "utf8");
  const line = (key: string) => INSTALL.find(i => i.key === key)!;
  it("the home page for agents gives each agent's line under Install the nextanalytica MCP", () => {
    const md = toMarkdown(sitePages()[0]!);
    expect(md).toContain("## Install the nextanalytica MCP");
    for (const i of INSTALL) expect(md).toContain(i.name + ": ");
    expect(md).toContain(`\`${line("codex").text}\``);
    expect(md).toContain(`[Add to Cursor](${CURSOR_INSTALL})`);
  });
  it("each client's docs page says the same line as the landing", () => {
    expect(doc("claude-code")).toContain(line("claude-code").text);
    expect(doc("codex")).toContain(line("codex").text);
    expect(doc("vscode")).toContain(line("vscode").text);
    expect(doc("cursor")).toContain(CURSOR_INSTALL);
  });
  it("VS Code's install link carries the server entry `code --add-mcp` takes", () => {
    const inner = decodeURIComponent(new URL(VSCODE_INSTALL).searchParams.get("url")!);
    expect(inner.startsWith("vscode:mcp/install?")).toBe(true);
    expect(JSON.parse(decodeURIComponent(inner.slice("vscode:mcp/install?".length)))).toEqual(VSCODE_SERVER);
    expect(VSCODE_SERVER).toEqual({ name: "nextanalytica", type: "http", url: MCP_URL });
  });
});
