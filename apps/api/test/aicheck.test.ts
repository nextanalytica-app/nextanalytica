import { describe, expect, it } from "vitest";
import type { Page } from "@nextanalytica/platform/sitecheck";
import { aiCheck, aiCheckService, canonical, ldTypes, noindex, normalizeDomain, robotsRules, visibleWords } from "../src/aicheck.ts";

const page = (url: string, status: number, body = "", headers: Record<string, string> = {}): Page => ({ url, status, body, headers });
const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");
const HOME = `<html><head><title>Acme &amp; Co</title><meta property="og:title" content="Acme"><meta name="description" content="We make things">
<meta property="og:image" content="/card.png"><link rel="canonical" href="https://www.acme.com/"><script type="application/ld+json">{"@graph":[{"@type":"Organization"},{"@type":"WebSite"}]}</script>
<script>var x = "${words(50)}"</script></head><body><h1>Acme</h1><p>${words(400)}</p></body></html>`;

/** A fake site: answers by path and user agent, with www. redirecting to the bare host. */
function site(o: { robots?: string; llms?: string; sitemap?: string; gptStatus?: number; home?: string; homeHeaders?: Record<string, string> } = {}) {
  const seen: string[] = [];
  const read = async (u: URL, ua: string): Promise<Page> => {
    seen.push(`${u.host}${u.pathname} ${ua.includes("GPTBot") ? "gpt" : "browser"}`);
    if (u.host === "acme.com" && u.pathname === "/") return page(u.href, 301, "", { location: "https://www.acme.com/" });
    if (u.pathname === "/") return ua.includes("GPTBot") && o.gptStatus ? page(u.href, o.gptStatus, "Forbidden") : page(u.href, 200, o.home ?? HOME, o.homeHeaders);
    if (u.pathname === "/robots.txt") return o.robots === undefined ? page(u.href, 404, "<html>Not found</html>") : page(u.href, 200, o.robots);
    if (u.pathname === "/llms.txt") return o.llms === undefined ? page(u.href, 404) : page(u.href, 200, o.llms);
    if (u.pathname === "/sitemap.xml") return o.sitemap === undefined ? page(u.href, 404) : page(u.href, 200, o.sitemap);
    return page(u.href, 404);
  };
  return { read, seen };
}
const check = (r: Awaited<ReturnType<typeof aiCheck>>, key: string) => r.checks.find(c => c.key === key)!;

describe("normalizeDomain", () => {
  it("keeps a host a person could own and refuses the rest", () => {
    expect(normalizeDomain(" https://www.Example.com/pricing?x=1 ")).toBe("example.com");
    expect(normalizeDomain("shop.example.co.uk:443")).toBe("shop.example.co.uk");
    for (const bad of ["localhost", "127.0.0.1", "10.0.0.1", "foo", "api.internal", "x.local", "", 42, "a b.com"]) expect(normalizeDomain(bad)).toBeNull();
  });
});

describe("robotsRules", () => {
  it("reads the bot's own group, else *, longest pattern winning and a tie going to Allow", () => {
    const txt = "User-agent: *\nDisallow: /\n\nUser-agent: GPTBot\nUser-agent: ClaudeBot\nAllow: /\n\nUser-agent: PerplexityBot\nAllow: /$\nDisallow: /\n";
    expect(robotsRules(txt, ["GPTBot", "ClaudeBot", "PerplexityBot", "CCBot"])).toEqual([
      { name: "GPTBot", rule: "allowed" }, { name: "ClaudeBot", rule: "allowed" }, { name: "PerplexityBot", rule: "allowed" }, { name: "CCBot", rule: "blocked" },
    ]);
  });
  it("treats an empty Disallow as nothing, names case-insensitively, and no group as unspecified", () => {
    expect(robotsRules("User-agent: gptbot\nDisallow:\n", ["GPTBot", "ClaudeBot"])).toEqual([{ name: "GPTBot", rule: "allowed" }, { name: "ClaudeBot", rule: "unspecified" }]);
    expect(robotsRules("# nothing\n", ["GPTBot"])).toEqual([{ name: "GPTBot", rule: "unspecified" }]);
  });
});

describe("page reading", () => {
  it("counts words outside scripts and styles, and finds JSON-LD types in @graph", () => {
    expect(visibleWords("<p>one two</p><script>three four</script><style>.a{}</style> five")).toBe(3);
    expect(ldTypes(HOME)).toEqual(["Organization", "WebSite"]);
  });
});

describe("noindex and canonical", () => {
  it("finds noindex in meta robots, a bot's own meta or X-Robots-Tag, and nothing in other tags", () => {
    expect(noindex('<meta name="robots" content="noindex, follow">', [])).toEqual(["meta robots: noindex, follow"]);
    expect(noindex("<meta content='none' name='GPTBot'>", [])).toEqual(["meta gptbot: none"]);
    expect(noindex('<meta name="description" content="noindex is a word"><meta name="robots" content="index, follow">', [{ "x-robots-tag": ["googlebot: noindex"] }]))
      .toEqual(["X-Robots-Tag: googlebot: noindex"]);
    expect(noindex('<meta name="robots" content="max-image-preview:large">', [{ "x-robots-tag": "noarchive" }])).toEqual([]);
  });
  it("reads the canonical from its link tag or a Link header, relative ones made absolute", () => {
    expect(canonical('<link href="/" rel="canonical">', {}, "https://www.acme.com/")).toBe("https://www.acme.com/");
    expect(canonical("<link rel=canonical href=https://acme.com/en>", {}, "https://www.acme.com/")).toBe("https://acme.com/en");
    expect(canonical("", { link: '<https://acme.com/>; rel="canonical"' }, "https://acme.com/")).toBe("https://acme.com/");
    expect(canonical('<link rel="alternate" href="/fr">', {}, "https://acme.com/")).toBe("");
  });
});

describe("aiCheck", () => {
  it("passes a site open to AI search, after following its redirect", async () => {
    const { read } = site({ robots: "User-agent: GPTBot\nDisallow: /\n\nSitemap: https://www.acme.com/sitemap.xml\n", llms: "# Acme\n" });
    const r = await aiCheck("acme.com", { read, now: new Date("2026-11-30T12:00:00Z") });
    expect(r.url).toBe("https://www.acme.com/");
    expect(r.title).toBe("Acme & Co");
    expect(r.words).toBeGreaterThanOrEqual(400);
    // GPTBot is a training crawler: blocking it keeps the site in AI search
    expect(check(r, "robots")).toEqual({ key: "robots", pass: true, value: "AI search open" });
    expect(r.bots.find(b => b.name === "GPTBot")!.rule).toBe("blocked");
    expect(r.bots.find(b => b.name === "OAI-SearchBot")!.rule).toBe("unspecified");
    expect(r.checks.every(c => c.pass)).toBe(true);
    expect(check(r, "sitemap").value).toBe("In robots.txt");
  });

  it("names what fails: search bots shut out, a firewall refusing GPTBot, text left to JavaScript, no llms.txt, schema or card", async () => {
    const { read } = site({ robots: "User-agent: *\nDisallow: /\n", gptStatus: 403, home: `<html><body><div id="root"></div><script>${words(900)}</script></body></html>` });
    const r = await aiCheck("acme.com", { read });
    const failed = Object.fromEntries(r.checks.filter(c => !c.pass).map(c => [c.key, c.value]));
    expect(Object.keys(failed).sort()).toEqual(["canonical", "card", "firewall", "llms", "robots", "schema", "sitemap", "text"]);
    expect(failed.robots).toMatch(/^\d+ blocked: OAI-SearchBot, ChatGPT-User/);
    expect(failed.firewall).toBe("403");
    expect(failed.text).toBe("0 words");
    expect(failed.card).toBe("Missing title, description, image");
  });

  it("shows Bytespider shut out without failing the site for it: ByteDance doesn't say it's for AI", async () => {
    const { read } = site({ robots: "User-agent: Bytespider\nDisallow: /\n" });
    const r = await aiCheck("acme.com", { read });
    expect(r.bots.find(b => b.name === "Bytespider")!.rule).toBe("blocked");
    expect(check(r, "robots")).toMatchObject({ pass: true, value: "AI search open" });
  });

  it("fails a home page that asks not to be indexed, or whose canonical names another address", async () => {
    const home = HOME.replace('href="https://www.acme.com/"', 'href="https://staging.acme.com/"');
    const r = await aiCheck("acme.com", { read: site({ home, homeHeaders: { "x-robots-tag": "noindex" } }).read });
    expect(check(r, "index")).toEqual({ key: "index", pass: false, value: "X-Robots-Tag: noindex" });
    expect(check(r, "canonical")).toEqual({ key: "canonical", pass: false, value: "Points to https://staging.acme.com/" });
  });

  it("doesn't take an HTML page served at /llms.txt or /robots.txt for the file", async () => {
    const { read } = site({ robots: "<!doctype html><p>app</p>", llms: "<!doctype html><p>app</p>" });
    const r = await aiCheck("acme.com", { read });
    expect(check(r, "llms")).toMatchObject({ pass: false, value: "HTML, not text" });
    expect(r.bots.every(b => b.rule === "unspecified")).toBe(true);
  });

  it("says why when the home page can't be read", async () => {
    await expect(aiCheck("acme.com", { read: async u => page(u.href, 503) })).rejects.toThrow("https://acme.com answered 503");
    await expect(aiCheck("acme.com", { read: async () => { throw new Error("That address isn't on the public internet."); } })).rejects.toThrow("isn't on the public internet");
  });
});

describe("aiCheckService", () => {
  it("keeps a result an hour and allows 10 new checks per requester in 10 minutes", async () => {
    let t = 0;
    const { read, seen } = site({ robots: "" });
    const s = aiCheckService({ read, now: () => t });
    await s.run("acme.com", "1.2.3.4");
    const calls = seen.length;
    await s.run("acme.com", "1.2.3.4");
    expect(seen.length).toBe(calls); // from memory, and it costs no allowance
    for (let i = 0; i < 9; i++) expect(await s.run(`site${i}.com`, "1.2.3.4")).not.toBeNull();
    expect(await s.run("other.com", "1.2.3.4")).toBeNull();
    expect(await s.run("other.com", "5.6.7.8")).not.toBeNull();
    t = 600_001;
    expect(await s.run("other2.com", "1.2.3.4")).not.toBeNull();
  });
});
