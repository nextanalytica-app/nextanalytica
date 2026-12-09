import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createStranger, type AddressInfo } from "node:net";
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * A Chromium launch argument that makes `localhost` 127.0.0.1 and nothing else: without it Chromium asks `[::1]:<port>`
 * first, where the test's server doesn't listen and another process may, and takes that answer. Two made-up sites map
 * here too, for the cookie shared by a site's subdomains and the link between two of a project's domains.
 */
const LOCALHOST_IS_127 = "--host-resolver-rules=MAP localhost 127.0.0.1, MAP *.shop.test 127.0.0.1, MAP *.mall.test 127.0.0.1";

/**
 * The built script in a real browser (Chromium through playwright-core): the page on one origin, the tracker's host on
 * another (as on a customer's website), a mock edge that serves `/c` as each test says and keeps what `/e` receives. It
 * proves what unit tests can't: the remote config switches the script without a new line and can't break the page,
 * and the sub-script runs only if it hashes to what t.js was built with.
 */
const ROOT = new URL("../../../", import.meta.url).pathname;
const DIST = new URL("../dist/", import.meta.url).pathname;
if (existsSync(`${ROOT}.tools/ms-playwright`)) process.env.PLAYWRIGHT_BROWSERS_PATH ??= `${ROOT}.tools/ms-playwright`;

/**
 * `lang`: the page's `<html lang>`; `delay`: ms before `/c` answers; `line`: in place of the line's default `data-cookieless`; `until`: what opening the
 * page waits for, `load` unless said (a script that never answers, added before `load`, holds `load` back for good).
 */
type Visit = { lang?: string; config?: unknown; status?: number; raw?: string; hang?: boolean; delay?: number; tamper?: boolean; init?: () => void; attrs?: string; line?: string; body?: string; until?: "load" | "domcontentloaded" };
let server: Server, browser: Browser, port = 0;
let current: Visit = {};
/** What `/e` received and when (`eAt`), how often `/c` was asked, and when it answered (`cAt`). */
const got = { e: [] as string[], c: 0, eAt: [] as number[], cAt: 0 };

const html = (v: Visit) => `<!doctype html><html${v.lang ? ` lang="${v.lang}"` : ""}><head><title>Reset password for john@example.com</title>
<script src="http://localhost:${port}/t.js" data-project="sk_northwind" ${v.line ?? "data-cookieless"} ${v.attrs ?? ""} defer></script></head>
<body><main>${v.body ?? ""}</main></body></html>`;

beforeAll(async () => {
  execFileSync("node", ["build.mjs"], { cwd: new URL("..", import.meta.url) });
  server = createServer((req, res) => {
    const u = new URL(req.url!, "http://x");
    const cors = { "access-control-allow-origin": "*" };
    // the app's own API, answering with the status its path names: /api/s/500
    const api = /\/api\/s\/(\d+)/.exec(u.pathname);
    if (api) { req.resume(); res.writeHead(Number(api[1]), { ...cors, "content-type": "text/plain" }).end("x"); return; }
    if (req.method === "POST") { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { got.e.push(b); got.eAt.push(Date.now()); res.writeHead(204, cors).end(); }); return; }
    if (u.pathname === "/c") {
      got.c++;
      const v = current;
      if (v.hang) return; // never answers
      const answer = () => { got.cAt = Date.now(); res.writeHead(v.status ?? 200, { ...cors, "content-type": "application/json" }).end(v.raw ?? JSON.stringify(v.config ?? {})); };
      if (v.delay) setTimeout(answer, v.delay); else answer();
      return;
    }
    if (/^\/(t\.js|a\/[\w-]+\.js)$/.test(u.pathname)) {
      const js = readFileSync(`${DIST}${u.pathname.slice(1)}`, "utf8");
      res.writeHead(200, { ...cors, "content-type": "text/javascript" }).end(current.tamper && u.pathname.startsWith("/a/") ? `${js};window.__pwned=1` : js);
      return;
    }
    if (u.pathname === "/favicon.ico") { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-type": "text/html" }).end(html(current));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
  const { chromium } = await import("playwright-core");
  // PLAYWRIGHT_CHANNEL=chrome uses an installed Google Chrome where Playwright's own Chromium isn't downloaded.
  browser = await chromium.launch({ headless: true, args: [LOCALHOST_IS_127], ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) }); // localhost is 127.0.0.1, where the server listens
}, 60_000);
afterAll(async () => { await browser?.close(); server?.close(); });

/** Opens a page under `v`, runs `steps`, hides the page (the script flushes), and returns what reached the edge. */
/** What a vendor's own server would answer: an empty script, one that throws, or none (it hangs). */
let vendorAnswer: "ok" | "throw" | "hang" = "ok";
async function visit(path: string, v: Visit, steps: (p: Page) => Promise<void> = async () => undefined, gpc = false) {
  // the last test's page, closed, may still send (a form it left counts as abandoned): let that land before counting
  await new Promise((r) => setTimeout(r, 300));
  current = v; got.e = []; got.c = 0; got.eAt = []; got.cAt = 0;
  const p = await browser.newPage();
  // The vendors' own hosts never reached from a test: each request is kept, and answered as the test says.
  const vendors: string[] = [];
  await p.route(/^https:\/\/(www\.googletagmanager\.com|connect\.facebook\.net)\//, (r) => {
    vendors.push(r.request().url());
    if (vendorAnswer === "hang") return;
    void r.fulfill({ status: 200, contentType: "text/javascript", body: vendorAnswer === "throw" ? "throw new Error('vendor broke')" : "" });
  });
  if (v.init) await p.addInitScript(v.init);
  if (gpc) await p.addInitScript(() => Object.defineProperty(navigator, "globalPrivacyControl", { value: true }));
  const errors: string[] = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(`http://127.0.0.1:${port}${path}`, { waitUntil: v.until ?? "load" });
  await p.waitForTimeout(400);
  await steps(p);
  await p.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); });
  await p.waitForTimeout(400);
  const pwned = await p.evaluate(() => (window as unknown as { __pwned?: number }).__pwned);
  await p.close();
  const events = got.e.flatMap((b) => (JSON.parse(b) as { c?: { cs?: string }; e: { t: string; n?: string; q?: string; p: string }[] }).e.map((e) => ({ ...e, b: JSON.parse(b).c })));
  return { events, errors, pwned, asked: got.c, vendors, eAt: [...got.eAt], cAt: got.cAt, bodies: [...got.e] };
}

describe("the script in a real browser", () => {
  it("whatever the config does, the page goes on and the line decides: an error, garbage, too big, no answer", async () => {
    for (const v of [{ status: 500, raw: "<html>oops</html>" }, { raw: "{not json" }, { raw: JSON.stringify({ g: "x".repeat(9000) }) }, { raw: "null" }, { hang: true }] as Visit[]) {
      const r = await visit("/pricing", v, async (p) => { if (v.hang) await p.waitForTimeout(3200); });
      expect(r.errors).toEqual([]);
      expect(r.asked).toBe(1);
      expect(r.events.map((e) => e.t)).toContain("pageview"); // cookieless, as the line says
    }
  }, 60_000);

  it("failed same-origin requests are reported (fetch and XHR, 5xx and network errors) and nothing else is", async () => {
    const r = await visit("/shop", { body: "<p>shop</p>" }, async (p) => {
      const out = await p.evaluate(async () => {
        const seen: string[] = [];
        await fetch("/api/s/500", { method: "POST" }).then((x) => seen.push(`fetch ${x.status}`));
        await fetch("http://127.0.0.1:1/api/items").catch((e) => seen.push(`rejected ${e instanceof TypeError}`)); // cross-origin: the app still sees the rejection
        await fetch("/api/s/404"); await fetch("/api/s/200");
        const ac = new AbortController(); const ab = fetch("/api/s/500", { signal: ac.signal }); ac.abort(); await ab.catch((e) => seen.push(`abort ${e.name}`));
        await new Promise<void>((done) => { const x = new XMLHttpRequest(); x.open("PUT", "/api/s/502?token=abc"); x.onloadend = () => { seen.push(`xhr ${x.status}`); done(); }; x.send(); });
        await new Promise<void>((done) => { const x = new XMLHttpRequest(); x.open("GET", "/api/s/500"); x.open("GET", "/api/s/204"); x.onloadend = () => done(); x.send(); });
        await new Promise<void>((done) => { const x = new XMLHttpRequest(); x.open("GET", "/api/s/500"); x.onloadend = () => done(); x.send(); x.abort(); });
        await fetch("/api/s/500", { method: "DELETE" }).catch(() => undefined);
        return seen;
      });
      expect(out).toEqual(["fetch 500", "rejected true", "abort AbortError", "xhr 502"]);
    });
    expect(r.errors).toEqual([]);
    const errs = r.events.filter((e) => e.t === "error").map((e) => ({ ek: (e as unknown as { ek?: string }).ek, err: (e as unknown as { err?: string }).err, p: e.p }));
    expect(errs).toEqual([
      { ek: "request", err: "POST /api/s/500 → 500", p: "/shop" },
      { ek: "request", err: "PUT /api/s/502 → 502", p: "/shop" },
      { ek: "request", err: "DELETE /api/s/500 → 500", p: "/shop" },
    ]);
  });

  it("the wrapper never throws into the app: a fetch that isn't a promise, a Symbol, a throwing toString behave as without the tag", async () => {
    const init = () => {
      const real = window.fetch.bind(window);
      window.fetch = ((u: unknown, i?: RequestInit) => (typeof u == "string" && u.includes("/api/odd") ? (42 as unknown as Promise<Response>) : real(u as string, i))) as typeof fetch;
    };
    const r = await visit("/shop", { init, body: "<p>shop</p>" }, async (p) => {
      const out = await p.evaluate(async () => {
        const seen: string[] = [];
        seen.push(`odd ${String(fetch("/api/odd") as unknown)}`);
        for (const bad of [Symbol("s"), { toString() { throw new Error("boom"); } }]) {
          let sync = false, rejected = false;
          try { await (fetch(bad as unknown as string) as Promise<unknown>).catch(() => { rejected = true; }); } catch { sync = true; }
          seen.push(`sync ${sync} rejected ${rejected}`);
        }
        return seen;
      });
      expect(out).toEqual(["odd 42", "sync false rejected true", "sync false rejected true"]);
    });
    expect(r.errors).toEqual([]);
  });

  it("the app keeps its unhandledrejection and its own error object", async () => {
    const init = () => {
      const real = window.fetch.bind(window);
      (window as unknown as { boom: object }).boom = { custom: 1 };
      (window as unknown as { unhandled: number }).unhandled = 0;
      addEventListener("unhandledrejection", () => { (window as unknown as { unhandled: number }).unhandled++; });
      window.fetch = ((u: unknown, i?: RequestInit) => (String(u).includes("/api/boom") ? Promise.reject((window as unknown as { boom: object }).boom) : real(u as string, i))) as typeof fetch;
    };
    await visit("/shop", { init, body: "<p>shop</p>" }, async (p) => {
      const same = await p.evaluate(async () => { try { await fetch("/api/boom"); return "resolved"; } catch (e) { return e === (window as unknown as { boom: object }).boom; } });
      expect(same).toBe(true);
      await p.evaluate(() => { void fetch("/api/boom"); }); // nobody handles this one
      await p.waitForTimeout(300);
      expect(await p.evaluate(() => (window as unknown as { unhandled: number }).unhandled)).toBe(1);
    });
  });

  it("a Request or a URL as the first argument; init.method wins; relative paths follow <base>", async () => {
    const r = await visit("/shop", { body: "<p>shop</p>" }, async (p) => {
      await p.evaluate(async () => {
        await fetch(new Request("/api/s/500", { method: "PATCH" }));
        await fetch(new Request("/api/s/501", { method: "PATCH" }), { method: "PUT" });
        await fetch(new URL("/api/s/502", location.href));
        document.head.insertAdjacentHTML("beforeend", '<base href="/app/">');
        await fetch("api/s/503");
      });
    });
    expect(r.events.filter((e) => e.t === "error").map((e) => (e as unknown as { err: string }).err)).toEqual([
      "PATCH /api/s/500 → 500", "PUT /api/s/501 → 501", "GET /api/s/502 → 502", "GET /app/api/s/503 → 503",
    ]);
  });

  it("a rejected same-origin fetch is reported as a network error and still rejects for the app", async () => {
    const r = await visit("/shop", { body: "<p>shop</p>" }, async (p) => {
      // a same-origin request the browser can't complete: the page's own server drops this path
      await p.route("**/api/down", (route) => route.abort("connectionrefused"));
      const rejected = await p.evaluate(() => fetch("/api/down").then(() => false, (e) => e instanceof TypeError));
      expect(rejected).toBe(true);
    });
    expect(r.errors).toEqual([]);
    expect(r.events.filter((e) => e.t === "error").map((e) => (e as unknown as { err: string }).err)).toEqual(["GET /api/down → network error"]);
  });

  it("the tag's own requests to the edge are never reported, and a project's other domain counts", async () => {
    const r = await visit("/shop", { attrs: 'data-domains="shop.test"', body: "<p>shop</p>" }, async (p) => {
      await p.evaluate(() => fetch("http://localhost:" + location.port + "/api/s/500").catch(() => undefined)); // the edge host the script came from: never reported
      await p.evaluate(() => fetch("http://www.shop.test:" + location.port + "/api/s/500").catch(() => undefined)); // a data-domains host: reported
    });
    expect(r.events.filter((e) => e.t === "error").map((e) => (e as unknown as { err: string }).err)).toEqual(["GET /api/s/500 → 500"]);
  });

  it("requests that fail while the page is hiding are not reported; once it shows again they are", async () => {
    const r = await visit("/shop", { body: "<p>shop</p>" }, async (p) => {
      await p.route("**/api/down", (route) => route.abort("connectionrefused"));
      await p.evaluate(async () => {
        const vis = (v: string) => { Object.defineProperty(document, "visibilityState", { value: v, configurable: true }); document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); };
        dispatchEvent(new Event("pagehide")); // leaving: the browser cancels what's in flight
        await fetch("/api/down").catch(() => undefined);
        await fetch("/api/s/500");
        dispatchEvent(new Event("pageshow")); // back from the cache
        await fetch("/api/s/502");
        vis("hidden");
        await fetch("/api/down").catch(() => undefined);
        vis("visible");
        await fetch("/api/s/503");
      });
    });
    expect(r.events.filter((e) => e.t === "error").map((e) => (e as unknown as { err: string }).err)).toEqual(["GET /api/s/502 → 502", "GET /api/s/503 → 503"]);
  });

  it("at most 5 failures per page view", async () => {
    const r = await visit("/shop", { body: "<p>shop</p>" }, async (p) => {
      await p.evaluate(async () => { for (let i = 0; i < 8; i++) await fetch(`/api/s/500?i=${i}`); });
    });
    expect(r.events.filter((e) => e.t === "error")).toHaveLength(5);
  });

  it("the first page view leaves before /c answers", async () => {
    const r = await visit("/pricing", { delay: 1500 }, async (p) => { await p.waitForTimeout(1500); });
    expect(r.events.map((e) => e.t)).toContain("pageview");
    expect(r.cAt).toBeGreaterThan(0);
    expect(r.eAt[0]).toBeLessThan(r.cAt);
  });

  it("a page left at once still counts", async () => {
    current = { hang: true }; got.e = [];
    const p = await browser.newPage();
    await p.goto(`http://127.0.0.1:${port}/pricing`);
    await p.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); });
    await p.waitForTimeout(300);
    await p.close();
    expect(got.e.flatMap((b) => (JSON.parse(b) as { e: { t: string }[] }).e).map((e) => e.t)).toContain("pageview");
  });

  it("with data-cookieless=\"off\" nothing leaves before a yes", async () => {
    const line = 'data-cookieless="off"';
    const r = await visit("/pricing", { line, delay: 500 }, async (p) => { await p.waitForTimeout(500); });
    expect(r.events).toEqual([]);
    const r2 = await visit("/pricing", { line, delay: 500 }, async (p) => { await p.evaluate(() => window.nextanalytica!.consent(true)); await p.waitForTimeout(200); });
    expect(r2.events.find((e) => e.t === "pageview")?.b).toMatchObject({ cs: "granted" });
  });

  it("a _na link is gone from the address before the page view", async () => {
    let search = "";
    const r = await visit(`/landing?_na=abcdef123~${Date.now().toString(36)}&x=1`, {}, async (p) => { search = await p.evaluate(() => location.search); });
    expect(search).toBe("?x=1");
    expect(r.events.map((e) => e.t)).toContain("pageview");
    for (const b of r.bodies) expect(b).not.toContain("_na");
  });

  it("Settings' Cookie identity: the first page view goes cookieless (the edge drops it), then nothing until a yes", async () => {
    const r = await visit("/pricing", { config: { ck: false } }, async (p) => { await p.waitForTimeout(300); });
    expect(r.events.map((e) => e.t)).toEqual(["pageview"]);
    expect(r.events[0]!.b).toMatchObject({ cs: "none" });
    const r2 = await visit("/pricing", { config: { ck: false } }, async (p) => { await p.waitForTimeout(300); await p.evaluate(() => window.nextanalytica!.consent(true)); });
    expect(r2.events.some((e) => e.b?.cs === "granted")).toBe(true);
  });

  it("goals without code, switched on from Settings, go as custom events; a click in a field never counts", async () => {
    const r = await visit("/thank-you?q=blue+shoes&email=john@example.com", {
      config: { g: [{ n: "signup", u: "/thank-you", v: 10, c: "USD" }, { n: "buy", s: "button.buy" }, { n: "field", s: "form" }], sq: ["q"] },
      body: `<button class="buy"><span id="inner">Buy</span></button><form><input id="f" name="x"></form>`,
    }, async (p) => { await p.waitForTimeout(300); await p.click("#inner"); await p.click("#f"); });
    expect(r.events.filter((e) => e.t === "custom").map((e) => e.n)).toEqual(["signup", "buy"]);
    expect(r.events.some((e) => (e.t as string) === "search")).toBe(false);
    expect(JSON.stringify(r.events)).not.toContain("john@example.com");
  });

  it("a click conversion set by the agent: a click inside the selector sends conversion_<key> with its value, once per click", async () => {
    const r = await visit("/pricing", {
      config: { g: [{ n: "conversion_demo", s: ".book-demo", v: 50, c: "EUR" }] },
      body: `<a class="book-demo" href="#"><span id="inner">Book a demo</span></a><button id="other">Other</button>`,
    }, async (p) => { await p.waitForTimeout(300); await p.click("#inner"); await p.click("#other"); });
    const sent = r.events.filter((e) => e.t === "custom") as unknown as { n: string; gv?: number; cu?: string }[];
    expect(sent.map((e) => [e.n, e.gv, e.cu])).toEqual([["conversion_demo", 50, "EUR"]]);
  });

  it("v1 events in a real page: outbound, tel, mailto, download, data-na-event, a form's steps (never a value), status", async () => {
    const r = await visit("/contact", {
      body: `<a id="out" href="https://github.com/x">gh</a><a id="tel" href="tel:+380441234567">call</a>
<a id="mail" href="mailto:ann@example.com">mail</a><a id="dl" href="/files/price-list.PDF">pdf</a><button id="cta" data-na-event="pricing_cta">Go</button>
<form id="demo" onsubmit="event.preventDefault()"><label for="em">Work email</label><input id="em" type="email"><input id="ph" name="phone"><button id="send">Send</button></form>`,
    }, async (p) => {
      await p.evaluate(() => document.querySelectorAll("a").forEach((a) => a.addEventListener("click", (e) => e.preventDefault())));
      for (const id of ["#out", "#tel", "#mail", "#dl", "#cta"]) await p.click(id);
      await p.fill("#em", "ann@example.com"); await p.fill("#ph", "+380 44 123 45 67"); await p.click("#send");
      // A single-page navigation to a page that marks itself not found.
      await p.evaluate(() => { document.body.insertAdjacentHTML("beforeend", "<div data-na-status='404'></div>"); history.pushState({}, "", "/gone"); });
    });
    expect(r.errors).toEqual([]);
    // The document's own status from the browser, a single-page view's from the page's mark.
    expect(r.events.filter((e) => e.t === "pageview").map((e) => [e.p, (e as unknown as { ps?: number }).ps])).toEqual([["/contact", 200], ["/gone", 404]]);
    expect(r.events.filter((e) => e.t === "click").map((e) => e.n)).toEqual(["outbound", "tel", "mailto", "download", "pricing_cta"]);
    expect(r.events.filter((e) => e.t === "form").map((e) => [e.n, (e as unknown as { fl?: string }).fl])).toEqual([["start", undefined], ["field", "Work email"], ["field", "phone"], ["submit", undefined]]);
    const text = JSON.stringify(r.events);
    for (const secret of ["ann@example.com", "380441234567", "123 45 67"]) expect(text).not.toContain(secret);
  });

  it("consent: no cookie before it; after it the na_id cookie and localStorage, 13 months, as the distinct id", async () => {
    current = { line: 'data-cookieless="off"' }; got.e = [];
    const p = await browser.newPage();
    await p.goto(`http://127.0.0.1:${port}/pricing`);
    await p.waitForTimeout(400);
    expect((await p.context().cookies()).filter((c) => c.name === "na_id")).toEqual([]);
    await p.evaluate(() => { window.nextanalytica!.consent(true); window.nextanalytica!.identify("customer-1", { plan: "team" }); });
    await p.waitForTimeout(300);
    const [c] = (await p.context().cookies()).filter((x) => x.name === "na_id");
    const stored = await p.evaluate(() => localStorage.getItem("na_id"));
    expect(c?.value).toBe(stored);
    expect(c!.expires * 1000 - Date.now()).toBeGreaterThan(390 * 86_400_000);
    await p.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); });
    await p.waitForTimeout(300);
    await p.close();
    const events = got.e.flatMap((b) => (JSON.parse(b) as { e: { t: string; di?: string; ai?: string }[] }).e);
    expect(events.find((e) => e.t === "pageview")!.di).toBe(stored);
    expect(events.find((e) => e.t === "identify")).toMatchObject({ di: "customer-1", ai: stored });
  });

  it("consent read from the banner: Google Consent Mode's yes counts, only when the project turned it on", async () => {
    const grant = async (p: Page) => { await p.evaluate(() => { const w = window as unknown as { dataLayer: unknown[] }; w.dataLayer = []; function gtag(..._a: unknown[]) { w.dataLayer.push(arguments); } gtag("consent", "update", { analytics_storage: "granted" }); }); await p.waitForTimeout(2300); };
    const line = 'data-cookieless="off"';
    const on = await visit("/pricing", { line, config: { cmp: true } }, grant);
    // Held until the banner's yes, then sent (two beacons sent together may arrive in either order).
    expect(on.events.map((e) => e.t)).toContain("pageview");
    expect(on.events.some((e) => e.b?.cs === "granted")).toBe(true);
    const off = await visit("/pricing", { line }, grant);
    expect(off.events).toEqual([]);
  }, 30_000);

  it("events a page already pushes to Google's dataLayer go as custom events and orders, never their personal data; Settings can switch them off", async () => {
    const body = `<script>window.dataLayer = window.dataLayer || []; dataLayer.push({ event: "gtm.js" }, { event: "sign_up", method: "Google", user_data: { email: "ann@example.com" } });</script>`;
    const buy = async (p: Page) => { await p.waitForTimeout(300); await p.evaluate(() => { const w = window as unknown as { dataLayer: unknown[] }; w.dataLayer.push({ ecommerce: null }); w.dataLayer.push({ event: "purchase", ecommerce: { transaction_id: "T-7", value: 49, currency: "EUR", items: [{ item_name: "Pro" }] } }); }); await p.waitForTimeout(200); };
    const on = await visit("/checkout", { body }, buy);
    expect(on.errors).toEqual([]);
    expect(on.events.filter((e) => e.t === "custom").map((e) => [e.n, (e as unknown as { pr?: unknown }).pr])).toEqual([["sign_up", { method: "Google" }]]);
    expect(on.events.filter((e) => e.t === "order").map((e) => { const o = e as unknown as { rf: string; gv: number; cu: string }; return [o.rf, o.gv, o.cu]; })).toEqual([["T-7", 49, "EUR"]]);
    expect(JSON.stringify(on.events)).not.toContain("ann@example.com");
    const off = await visit("/checkout", { body, config: { dl: false } }, buy);
    expect(off.events.filter((e) => e.t === "custom" || e.t === "order")).toEqual([]);
  });

  it("a consent the page queued before t.js loaded counts before the first page view: a no sends nothing", async () => {
    const init = () => { (window as unknown as { nextanalytica: object }).nextanalytica = { __q: [["consent", [false]]] }; };
    const r = await visit("/pricing", { init }, async (p) => { await p.waitForTimeout(300); });
    expect(r.errors).toEqual([]);
    expect(r.events).toEqual([]);
  });

  it("a queued yes: the landing page view already carries the visitor's id", async () => {
    const init = () => { (window as unknown as { nextanalytica: object }).nextanalytica = { __q: [["consent", [true]]] }; };
    const r = await visit("/pricing", { init });
    const views = r.events.filter((e) => e.t === "pageview") as unknown as { di?: string; b: { cs?: string } }[];
    expect(views).toHaveLength(1);
    expect(views[0]!.b.cs).toBe("granted");
    expect(views[0]!.di).toBeTruthy();
  });

  it("a /c that answers after 3 s still applies: dl: false stops the dataLayer from then on", async () => {
    const body = `<script>window.dataLayer = [{ event: "gtm.js" }];</script>`;
    const buy = (id: string) => (p: Page) => p.evaluate((id) => { (window as unknown as { dataLayer: unknown[] }).dataLayer.push({ event: "purchase", ecommerce: { transaction_id: id, value: 9, currency: "EUR" } }); }, id);
    const r = await visit("/checkout", { body, delay: 4000, config: { dl: false } }, async (p) => {
      await p.waitForTimeout(3000); await buy("T-before")(p); // x.js started at 3 s with the line's settings
      await p.waitForTimeout(1300); await buy("T-after")(p); // /c has answered
      await p.waitForTimeout(200);
    });
    expect(r.cAt).toBeGreaterThan(0);
    expect(r.events.filter((e) => e.t === "order").map((e) => (e as unknown as { rf: string }).rf)).toEqual(["T-before"]);
  }, 30_000);

  it("a /c that answers after 3 s with ck: false: later batches stop", async () => {
    const r = await visit("/pricing", { delay: 4000, config: { ck: false }, body: `<button id="cta" data-na-event="cta">Go</button>` }, async (p) => {
      await p.waitForTimeout(4300); await p.click("#cta"); await p.waitForTimeout(200);
    });
    expect(r.cAt).toBeGreaterThan(0);
    expect(r.events.map((e) => e.t)).toEqual(["pageview"]);
  }, 30_000);

  it("x.js fetched early starts with the settled config", async () => {
    const body = `<script>window.dataLayer = [{ event: "gtm.js" }];</script>`;
    const buy = async (p: Page) => { await p.evaluate(() => { (window as unknown as { dataLayer: unknown[] }).dataLayer.push({ event: "purchase", ecommerce: { transaction_id: "T-8", value: 9, currency: "EUR" } }); }); await p.waitForTimeout(900); };
    const orders = (r: { events: { t: string }[] }) => r.events.filter((e) => e.t === "order");
    expect(orders(await visit("/checkout", { body, delay: 800, config: { dl: false } }, buy))).toEqual([]);
    expect(orders(await visit("/checkout", { body, delay: 800 }, buy))).toHaveLength(1);
  });

  describe("vendor tags (Settings → Tags)", () => {
    const ids = { ga: "G-ABC1234", aw: "AW-123456789", fb: "1234567890123456" };
    const yes = async (p: Page) => { await p.waitForTimeout(300); await p.evaluate(() => window.nextanalytica!.consent(true)); await p.waitForTimeout(400); };
    const wait = async (p: Page) => { await p.waitForTimeout(600); };

    it("waiting for the visitor's yes (the default): nothing loads before it, every vendor after one yes", async () => {
      const before = await visit("/pricing", { config: { vd: ids } }, wait);
      expect(before.vendors).toEqual([]);
      expect(before.events.map((e) => e.t)).toContain("pageview");
      const after = await visit("/pricing", { config: { vd: ids } }, yes);
      expect(after.vendors).toEqual(["https://www.googletagmanager.com/gtag/js?id=G-ABC1234", "https://connect.facebook.net/en_US/fbevents.js"]);
      expect(after.errors).toEqual([]);
    });

    it("Global Privacy Control is a no: with waiting on, even the site's own yes loads nothing", async () => {
      const r = await visit("/pricing", { config: { vd: ids } }, yes, true);
      expect(r.vendors).toEqual([]);
    });

    it("load right away: the tags load with no answer at all", async () => {
      const r = await visit("/pricing", { config: { vd: { ...ids, w: false } } }, wait);
      expect(r.vendors).toHaveLength(2);
      expect(r.events.map((e) => e.t)).toContain("pageview");
    });

    it("an id that isn't its vendor's format never reaches the page, and nothing loads for it", async () => {
      const r = await visit("/pricing", { config: { vd: { w: false, ga: "G-1\"><script>window.__pwned=1</script>", fb: "https://evil.example/x.js" } } }, wait);
      expect(r.vendors).toEqual([]);
      expect(r.pwned).toBeUndefined();
    });

    it("a tag already on the page isn't loaded again", async () => {
      const body = `<script>window.dataLayer=[];function gtag(){dataLayer.push(arguments)}gtag("js",new Date());gtag("config","G-ABC1234");</script>`;
      const r = await visit("/pricing", { config: { vd: { w: false, ga: ids.ga } }, body }, wait);
      expect(r.vendors).toEqual([]);
    });

    it("a vendor script that throws or never answers doesn't stop the page views being counted", async () => {
      for (const a of ["throw", "hang"] as const) {
        vendorAnswer = a;
        try {
          // A vendor script added before the page's `load` holds `load` back while it loads: forever, when it hangs. Whether
          // it's added before `load` depends on how fast `/c` answers, so the page is opened without waiting for `load`.
          const r = await visit("/pricing", { config: { vd: { ...ids, w: false } }, until: "domcontentloaded" }, wait);
          expect(r.vendors.length).toBeGreaterThan(0);
          expect(r.events.map((e) => e.t)).toContain("pageview");
        } finally { vendorAnswer = "ok"; }
      }
    }, 60_000);
  });

  it("no sv in the config: a conversion is sent, and no other file is loaded and nobody is asked", async () => {
    // x.js's and v.js's copies are the only files under /a/ a page like this may load
    const manifest = JSON.parse(readFileSync(`${DIST}manifest.json`, "utf8")) as Record<string, { name: string }>;
    const known = new Set([manifest["x.js"]!.name, manifest["v.js"]!.name].map((n) => `http://localhost:${port}/${n}`));
    const requested: string[] = [];
    const r = await visit("/checkout", { config: {}, lang: "en" }, async (p) => {
      p.on("request", (q) => requested.push(q.url()));
      await p.waitForTimeout(300);
      await p.evaluate(() => window.nextanalytica!.order({ ref: "A-10492", value: 49, currency: "EUR" }));
      await p.waitForTimeout(500);
      expect(await p.locator("[data-nextanalytica-survey]").count()).toBe(0);
    });
    expect(r.events.filter((e) => e.t === "order")).toHaveLength(1);
    expect(requested.filter((u) => /\/a\/[\w-]{32}\.js$/.test(u) && !known.has(u))).toEqual([]);
    expect(r.events.filter((e) => e.n === "heard_from")).toEqual([]);
  });

  it("a sub-script that doesn't hash to what t.js was built with never runs", async () => {
    const r = await visit("/thank-you", { tamper: true, config: { g: [{ n: "signup", u: "/thank-you" }] } }, async (p) => { await p.waitForTimeout(500); });
    expect(r.pwned).toBeUndefined();
    expect(r.events.filter((e) => e.t === "custom")).toEqual([]);
    expect(r.errors).toEqual([]);
  });

  it("a page asked for by name reaches this server, whatever answers on [::1] at its port", async () => {
    // Another process on the IPv6 loopback at our port: for `localhost` Chromium asks [::1] first, and would take its answer.
    let hits = 0;
    const stranger = createStranger((s) => { hits++; s.on("error", () => undefined); s.end("HTTP/1.1 200 OK\r\ncontent-type: text/html\r\nconnection: close\r\n\r\n<title>a stranger</title>"); });
    // Not held where the machine has no IPv6 loopback, or where something already answers there: then that is the stranger.
    const held = await new Promise<boolean>((ok) => { stranger.once("error", () => ok(false)); stranger.listen(port, "::1", () => ok(true)); }); // listen-any: the stranger this test is about
    try {
      current = {};
      const p = await browser.newPage();
      await p.goto(`http://localhost:${port}/pricing`);
      expect(await p.title()).toBe("Reset password for john@example.com");
      await p.close();
      if (held) expect(hits).toBe(0);
    } finally { stranger.close(); }
  });
});

describe("the app's release", () => {
  it("browser.ts reads data-release into the context, trimmed and cut to 80 characters", async () => {
    for (const [attr, want] of [["v42", "v42"], ["  v43  ", "v43"], ["y".repeat(120), "y".repeat(80)]] as const) {
      const r = await visit("/rel", { attrs: `data-release="${attr}"` });
      expect(r.events.find((e) => e.t === "pageview")?.b, JSON.stringify(r.events)).toMatchObject({ rl: want });
    }
    const none = await visit("/rel", {});
    expect(none.events.find((e) => e.t === "pageview")?.b).not.toHaveProperty("rl");
  }, 30_000);
});

describe("one visitor across a site's hosts and a project's domains", () => {
  type Ev = { t: string; di?: string; p?: string };
  const events = () => got.e.flatMap((b) => (JSON.parse(b) as { e: Ev[] }).e);
  const hide = (p: Page) => p.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); });

  it("the first-party id is a cookie on the site's own domain, so www and app are one visitor", async () => {
    current = { config: { ck: false }, attrs: 'data-consent="granted"' }; got.e = [];
    const ctx = await browser.newContext();
    for (const host of ["www", "app"]) {
      const p = await ctx.newPage();
      await p.goto(`http://${host}.shop.test:${port}/${host}`);
      await p.waitForTimeout(400); await hide(p); await p.waitForTimeout(200); await p.close();
    }
    const ids = events().filter((e) => e.t === "pageview").map((e) => e.di);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBeTruthy();
    expect(ids[1]).toBe(ids[0]);
    const cookies = await ctx.cookies();
    expect(cookies.find((c) => c.name === "na_id")).toMatchObject({ domain: ".shop.test", value: ids[0] });
    // the domain it found, for a server that renews the cookie (@nextanalytica/tag/server)
    expect(cookies.find((c) => c.name === "na_d")).toMatchObject({ domain: ".shop.test", value: "shop.test" });
    await ctx.close();
  });

  it("an id kept on one host before moves to the site's domain, not a new visitor", async () => {
    current = { config: { ck: false }, attrs: 'data-consent="granted"', body: '<script>document.cookie="na_id=kept-1;path=/;max-age=9999"</script>' }; got.e = [];
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    await p.goto(`http://www.shop.test:${port}/`);
    await p.waitForTimeout(400); await hide(p); await p.waitForTimeout(200);
    expect(events().find((e) => e.t === "pageview")!.di).toBe("kept-1");
    const ours = (await ctx.cookies()).filter((c) => c.name === "na_id");
    expect(ours.map((c) => [c.domain, c.value])).toEqual([[".shop.test", "kept-1"]]);
    await ctx.close();
  });

  it("when the site's server renews the cookie (na_s), the script doesn't write it again, so Safari keeps the server's", async () => {
    const set = 'document.cookie="na_id=srv-1;path=/;max-age=1000;domain=shop.test";document.cookie="na_d=shop.test;path=/;max-age=1000;domain=shop.test";document.cookie="na_s=1;path=/;max-age=1000;domain=shop.test"';
    current = { config: { ck: false }, attrs: 'data-consent="granted"', body: `<script>${set}</script>` }; got.e = [];
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    await p.goto(`http://www.shop.test:${port}/`);
    await p.waitForTimeout(400); await hide(p); await p.waitForTimeout(200);
    expect(events().find((e) => e.t === "pageview")!.di).toBe("srv-1");
    const ours = (await ctx.cookies()).filter((x) => x.name === "na_id");
    expect(ours.map((c) => c.domain)).toEqual([".shop.test"]); // no second one on the host
    expect(ours[0]!.expires * 1000 - Date.now()).toBeLessThan(1100 * 1000); // still the server's, not 13 months from the script
    await ctx.close();
  });

  it("a link to another of the project's domains carries the visitor, briefly, and the next page drops it from the address", async () => {
    current = { config: { ck: false }, attrs: `data-consent="granted" data-domains="mall.test"`, body: `<a id="go" href="http://pay.mall.test:${port}/checkout?step=1">Pay</a><a id="out" href="http://elsewhere.shop.test:${port}/x">x</a>` }; got.e = [];
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    await p.goto(`http://www.shop.test:${port}/cart`);
    await p.waitForTimeout(400);
    // a link to the site's own domain stays as it is
    expect(await p.evaluate(() => { const a = document.getElementById("out") as HTMLAnchorElement; a.addEventListener("click", (e) => e.preventDefault()); a.click(); return a.href; })).not.toContain("_na=");
    await Promise.all([p.waitForURL(/pay\.mall\.test/), p.click("#go")]);
    await p.waitForTimeout(500);
    expect(p.url()).toBe(`http://pay.mall.test:${port}/checkout?step=1`);
    await hide(p); await p.waitForTimeout(200);
    const views = events().filter((e) => e.t === "pageview");
    expect(views.map((e) => e.p)).toEqual(["/cart", "/checkout"]);
    expect(views[1]!.di).toBe(views[0]!.di);
    await ctx.close();
  });

  it("without consent no link carries anything, and an old or broken link is ignored", async () => {
    current = { config: { ck: false }, attrs: 'data-domains="mall.test"', body: `<a id="go" href="http://pay.mall.test:${port}/checkout">Pay</a>` }; got.e = [];
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    await p.goto(`http://www.shop.test:${port}/cart`);
    await p.waitForTimeout(400);
    expect(await p.evaluate(() => { const a = document.getElementById("go") as HTMLAnchorElement; a.addEventListener("click", (e) => e.preventDefault()); a.click(); return a.href; })).not.toContain("_na=");
    // granted on the other side, but the link is ten minutes old: a new visitor there
    current = { ...current, attrs: 'data-consent="granted"' };
    const old = `x-old-1~${(Date.now() - 600_000).toString(36)}`;
    await p.goto(`http://pay.mall.test:${port}/checkout?_na=${old}`);
    await p.waitForTimeout(400);
    expect(p.url()).toBe(`http://pay.mall.test:${port}/checkout`);
    await hide(p); await p.waitForTimeout(200);
    expect(events().find((e) => e.p === "/checkout")!.di).not.toBe("x-old-1");
    await ctx.close();
  });
});
