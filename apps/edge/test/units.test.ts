import { describe, expect, it } from "vitest";
import { growth, SLOW_MS } from "../../../vitest.shared";
import { appErrorHash, collect, cutIp, hash64, rows, type Row } from "../src/collect";
import { deviceOf, parseUa } from "../src/ua";

/**
 * The edge's units: what it adds to each event and what it never keeps. Rows are the v1 `events` table's
 * (services/ingest/schema.sql), plus `tz` and the identity fields the ingest reads.
 */
const project = { projectId: "northwind", domain: "northwind.io", salt: "project-salt-0123456789abcdef", tz: "Europe/Kyiv", retention_days: 90 };
const UA_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const UA_CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const ev = { sid: "s-1", vid: "na-1", di: "na-1", p: "/pricing", pv: "pv-1" };
const batch = {
  k: "sk_northwind",
  c: { ss: 1_700_000_000_000, sr: "https://www.google.com/", su: { s: "news", m: "email", c: "oct", ct: "hero", tm: "kw" }, ck: "gclid", cv: "Cj0KCQ-abc", lg: "uk-UA", cs: "granted", v: "3.0.0", g: { company: "acme.com" } },
  e: [
    { ...ev, t: "pageview", ts: 1_700_000_000_100, p: "/pricing?x=1", sq: 1, h: "northwind.io", ti: "Pricing", ps: 200, r: "https://www.google.com/", d: "mobile" },
    { ...ev, t: "click", ts: 1_700_000_000_200, n: "outbound", th: "GitHub.com" },
    { ...ev, t: "order", ts: 1_700_000_000_300, p: "/checkout", pv: "pv-2", rf: "#10412", gv: 129.99, cu: "eur" },
    { ...ev, t: "vital", ts: 1_700_000_000_400, vt: { lcp: 2310, inp: 180, cls: 0.04, fcp: 1200, ttfb: 420 } },
  ],
};
const req = (b: unknown, ua = UA_IPHONE) => new Request("https://t.nextanalytica.app/e", { method: "POST", body: JSON.stringify(b), headers: { origin: "https://northwind.io", "user-agent": ua, "sec-fetch-mode": "no-cors" } }); // as a browser sends it

async function run(b: unknown = batch, extra: Partial<Parameters<typeof collect>[1]> = {}) {
  const got: Row[] = [];
  const r = await collect(req(b), {
    lookup: async () => project, sink: async (rs) => void got.push(...rs), now: 1_700_000_000_500, place: { country: "UA" },
    ip: "203.0.113.77", ua: UA_IPHONE, daySalt: async () => "salt-of-the-day", ...extra,
  });
  return { r, got };
}

describe("the edge's units", () => {
  it("keeps an ad id the ad's URL template puts in utm_content (`ad_` + id)", async () => {
    const { got } = await run({ ...batch, c: { ...batch.c, su: { s: "facebook", c: "x", ct: "ad_120210123456789012" } } });
    expect(got.length).toBeGreaterThan(0);
    for (const row of got) expect(row.utm_content).toBe("ad_120210123456789012");
  });

  it("an order from the Shopify pixel keeps its order id, the pulled order's own reference; any other number is scrubbed", async () => {
    const order = (rf: string) => ({ ...batch, e: [{ ...ev, t: "order", ts: 1_700_000_000_300, rf, gv: 1999.9, cu: "uah" }] });
    expect((await run(order("order:shop-1.myshopify.com:7631182037287"))).got[0]).toMatchObject({ order_ref: "order:shop-1.myshopify.com:7631182037287" });
    for (const rf of ["7631182037287", "order:shop-1.example.com:7631182037287", "order:a@b.io:7631182037287"])
      expect((await run(order(rf))).got[0]!.order_ref).not.toMatch(/7631182037287|a@b/);
  });

  it("rows carry the batch's release; without one the column is left out", async () => {
    const { got } = await run({ ...batch, c: { ...batch.c, rl: "v42" } });
    expect(got.length).toBeGreaterThan(0);
    for (const row of got) expect(row.release).toBe("v42");
    const none = await run();
    for (const row of none.got) expect("release" in row).toBe(false);
  });

  it("stamps the visit on every event: its source, channel, country, browser, OS, language, consent, groups, time zone and retention", async () => {
    const { r, got } = await run();
    expect(r).toEqual({ status: 204, rows: 4 });
    for (const row of got) {
      expect(row).toMatchObject({ project_id: "northwind", referrer_host: "google.com", utm_source: "news", utm_medium: "email", utm_campaign: "oct", utm_content: "hero", utm_term: "kw",
        click_id_kind: "gclid", channel: "Paid search", country: "UA", browser: "Safari", os: "iOS", language: "uk-UA", consented: 1, group_keys: { company: "acme.com" },
        tracker_version: "3.0.0", tz: "Europe/Kyiv", retention_days: 90, is_bot: 0, hostname: "northwind.io" });
    }
    expect(got[0]).toMatchObject({ type: "pageview", path: "/pricing", seq: 1, title: "Pricing", status: 200, device: "mobile", click_id: "Cj0KCQ-abc" });
    // The ad click's own id only where the visit landed.
    expect(got.slice(1).map((x) => x.click_id)).toEqual([undefined, undefined, undefined]);
    expect(got[1]).toMatchObject({ type: "click", name: "outbound", target_host: "github.com" });
    expect(got[2]).toMatchObject({ type: "order", order_ref: "#10412", value_micros: 129_990_000, currency: "EUR" });
    expect(got[3]).toMatchObject({ type: "vital", lcp_ms: 2310, inp_ms: 180, cls: 0.04, fcp_ms: 1200, ttfb_ms: 420 });
  });

  it("every row is the v1 table's columns, plus tz and identity fields for the ingest; nothing of the old schema", async () => {
    const { got } = await run();
    const old = ["session_start", "landing_path", "assistant", "source", "medium", "page_title", "page_status", "screen_w", "lat", "lon", "city", "region", "ip_trunc", "day_hash", "bot_reason", "layout_hash"];
    for (const row of got) for (const k of old) expect(row, k).not.toHaveProperty(k);
  });

  it("ids become 64-bit hashes; after consent the distinct id is the tracker's; before it, the day's hash and no distinct id", async () => {
    const { got } = await run();
    expect(got[0]!.session_id).toBe(hash64("s-1"));
    expect(got[0]!.visitor_id).toBe(hash64("na-1"));
    expect(got[0]!.pageview_id).toBe(hash64("pv-1"));
    expect(got[0]!.distinct_id).toBe("na-1");
    const nc = { ...batch, c: { ...batch.c, cs: "none" as const }, e: batch.e.map((e) => ({ ...e, vid: e.sid })) };
    const a = await run(nc), b = await run({ ...nc, e: nc.e.map((e) => ({ ...e, sid: "s-2", vid: "s-2" })) });
    expect(a.got[0]).toMatchObject({ consented: 0 });
    expect(a.got[0]!.distinct_id).toBeUndefined();
    expect(a.got[0]!.group_keys).toBeUndefined();
    expect(a.got[0]!.visitor_id).not.toBe(hash64("s-1"));
    expect(b.got[0]!.visitor_id).toBe(a.got[0]!.visitor_id); // another visit, same day, same person
    const tomorrow = await run(nc, { daySalt: async () => "another-day" });
    expect(tomorrow.got[0]!.visitor_id).not.toBe(a.got[0]!.visitor_id);
  });

  it("identity events: identify links the anonymous id; set and group carry their properties; none without consent", async () => {
    const e = [
      { ...ev, t: "identify", ts: 1_700_000_000_100, di: "customer-881", ai: "na-1", pp: { email: "ann@example.com", note: "call +380 50 123 45 67", key: "sk_live_a1B2c3D4e5F6g7H8i9J0" } },
      { ...ev, t: "set", ts: 1_700_000_000_200, di: "customer-881", pp: { plan: "team" } },
      { ...ev, t: "group", ts: 1_700_000_000_300, di: "customer-881", gt: "company", gk: "acme.com", gp: { name: "Acme", contact: "bob@acme.com" } },
    ];
    const { got } = await run({ ...batch, e });
    expect(got[0]).toMatchObject({ type: "identify", distinct_id: "customer-881", anon_distinct_id: "na-1", person_properties: { email: "ann@example.com", note: "call [phone]", key: "sk_live_[token]" } });
    expect(got[1]).toMatchObject({ type: "set", person_properties: { plan: "team" } });
    expect(got[2]).toMatchObject({ type: "group", group_type: "company", group_key: "acme.com", group_properties: { name: "Acme", contact: "[email]" } });
    const before = await run({ ...batch, c: { ...batch.c, cs: "none" }, e: [batch.e[0], ...e] });
    expect(before.r.rows).toBe(1);
    expect(before.got.map((x) => x.type)).toEqual(["pageview"]);
  });

  it("forms, errors, custom events and leave land in their columns; an error's hash groups the same message", async () => {
    const { got } = await run({ ...batch, e: [
      { ...ev, t: "form", ts: 1, n: "field", fi: "signup", fl: "Work email" },
      { ...ev, t: "error", ts: 2, err: "TypeError: x is undefined", es: "/app.js:12:3" },
      { ...ev, t: "error", ts: 3, err: "TypeError: x is undefined", es: "/app.js:12:3" },
      { ...ev, t: "custom", ts: 4, n: "video_played", pr: { plan: "team" }, gv: 9, cu: "EUR" },
      { ...ev, t: "leave", ts: 5, ms: 48200.4, md: 75 },
    ] });
    expect(got[0]).toMatchObject({ type: "form", name: "field", form_id: "signup", field: "Work email" });
    expect(got[1]).toMatchObject({ type: "error", name: "script_error", error_message: "TypeError: x is undefined (/app.js:12:3)" });
    expect(got[1]!.error_hash).toMatch(/^\d+$/);
    expect(got[2]!.error_hash).toBe(got[1]!.error_hash);
    expect(got[3]).toMatchObject({ type: "custom", name: "video_played", props: { plan: "team" }, value_micros: 9_000_000, currency: "EUR" });
    expect(got[4]).toMatchObject({ type: "leave", engaged_ms: 48200, scroll_pct: 75 });
  });

  it("a request failure is stored as request_failed, with its message and a hash that groups the same one", async () => {
    const { got } = await run({ ...batch, e: [
      { ...ev, t: "error", ek: "request", ts: 1, err: "POST /api/checkout → 500" },
      { ...ev, t: "error", ek: "request", ts: 2, err: "POST /api/checkout → 500" },
    ] });
    expect(got[0]).toMatchObject({ type: "error", name: "request_failed", error_message: "POST /api/checkout → 500" });
    expect(got[1]!.error_hash).toBe(got[0]!.error_hash);
  });

  it("a request failure's path has its ids folded, so the same endpoint with another id is the same failure", async () => {
    const { got } = await run({ ...batch, e: [
      { ...ev, t: "error", ek: "request", ts: 1, err: "GET /api/orders/123 → 500" },
      { ...ev, t: "error", ek: "request", ts: 2, err: "GET /api/orders/124 → 500" },
      { ...ev, t: "error", ek: "request", ts: 3, err: "DELETE /api/users/3f2b8c1e-9a4d-4e2f-8b1a-0c9d8e7f6a5b/sessions/a1b2c3d4e5f60718 → network error" },
      { ...ev, t: "error", ek: "request", ts: 4, err: "GET /api/orders/v2/how-to-2025 → 502" },
      { ...ev, t: "error", ts: 5, err: "Not found: /api/orders/123" },
    ] });
    expect(got[0]).toMatchObject({ name: "request_failed", error_message: "GET /api/orders/:id → 500" });
    expect(got[1]!.error_hash).toBe(got[0]!.error_hash);
    expect(got[2]).toMatchObject({ error_message: "DELETE /api/users/:id/sessions/:id → network error" });
    expect(got[3]).toMatchObject({ error_message: "GET /api/orders/v2/how-to-2025 → 502" });
    expect(got[4]).toMatchObject({ name: "script_error", error_message: "Not found: /api/orders/123" });
  });

  it("the IP: hashed with the day's salt for counting, and the address nowhere", async () => {
    const { got } = await run();
    expect(JSON.stringify(got)).not.toContain("203.0.113");
    expect(cutIp("2001:db8:85a3:8d3:1319:8a2e:370:7348")).toBe("2001:db8:85a3::");
    expect(cutIp("not an ip")).toBe("");
  });

  it("browser, OS and device from the user agent, which is then dropped; bots are flagged", async () => {
    const { got } = await run();
    expect(got[0]).toMatchObject({ browser: "Safari", os: "iOS", is_bot: 0 });
    expect(JSON.stringify(got)).not.toContain("AppleWebKit");
    expect(parseUa(UA_CHROME)).toMatchObject({ browser: "Chrome", browserVersion: "130", os: "Windows", osVersion: "10", brand: "", bot: "" });
    expect([deviceOf(UA_IPHONE), deviceOf(UA_CHROME), deviceOf("Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 Chrome/130.0 Safari/537.36"), deviceOf(""), deviceOf(undefined)])
      .toEqual(["mobile", "desktop", "tablet", "other", "other"]);
    // The tracker's own device wins; without it, the user agent's.
    expect(got[1]!.device).toBe("mobile");
    const { got: bot } = await run(batch, { ua: "Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)" });
    expect(bot[0]).toMatchObject({ is_bot: 1, bot_name: "ClaudeBot" });
    expect(bot[1]).toMatchObject({ device: "other" });
  });

  it("an old tracker (no context) still gets its source from the page view", async () => {
    const { got } = await run({ k: "sk_northwind", e: [{ t: "pageview", ts: 1_700_000_000_100, sid: "s", vid: "v", p: "/", r: "https://chatgpt.com/", d: "desktop" }] });
    expect(got[0]).toMatchObject({ channel: "AI assistants", ai_source: "chatgpt", referrer_host: "chatgpt.com", consented: 0 });
  });
});

describe("the edge keeps less", () => {
  it("scrubs every value of custom and group properties; keys stay", async () => {
    const { got } = await run({ ...batch, e: [{ ...ev, t: "custom", ts: 1_700_000_000_100, n: "signup", pr: { who: "bob@example.com", card: "4111111111111111", colour: "red" } }] });
    expect(got[0]!.props).toEqual({ who: "[email]", card: "[number]", colour: "red" });
  });
});

describe("the edge takes phone numbers out of free text", () => {
  const PHONES = ["+380 50 123 45 67", "(415) 555-0132"];
  const KEEP = "2026-11-08 at 06:30: +13.4%, 1 200 visits, €49.00";
  const said = (x: string) => `Call ${x} today`;

  it("from the page title, an error, a field's label and event properties", async () => {
    for (const phone of PHONES) {
      const t = said(phone);
      const { got } = await run({ ...batch, e: [
        { ...ev, t: "pageview", ts: 1_700_000_000_100, p: "/contact", ti: t },
        { ...ev, t: "error", ts: 1_700_000_000_160, p: "/contact", err: t, es: "app.js" },
        { ...ev, t: "form", ts: 1_700_000_000_165, n: "field", fi: "contact", fl: t },
        { ...ev, t: "custom", ts: 1_700_000_000_180, p: "/contact", n: "lead", pr: { said: t, colour: "red" } },
      ] });
      const want = "Call [phone] today";
      expect(got[0], phone).toMatchObject({ title: want });
      expect(got[1], phone).toMatchObject({ error_message: `${want} (app.js)` });
      expect(got[2], phone).toMatchObject({ field: want });
      expect(got[3]!.props, phone).toEqual({ said: want, colour: "red" });
    }
  });

  it("never from a path, and never a date, a time, a percentage, a count or a price", async () => {
    const { got } = await run({ ...batch, e: [{ ...ev, t: "pageview", ts: 1_700_000_000_100, p: "/orders/415-555-0132", ti: KEEP }] });
    expect(got[0]).toMatchObject({ path: "/orders/415-555-0132", title: KEEP });
  });
});

describe("app batches (React Native)", () => {
  const ap = { id: "com.example.Shop", pl: "ios" as const, v: "2.1.0", b: "41", os: "iOS", osv: "18.1", dm: "iPhone15,2" };
  const UA_APP = "nextanalytica-react-native/1.0.0 (iOS 18.1; iPhone15,2)";
  const screen = { ...ev, t: "pageview" as const, ts: 1_700_000_000_100, p: "/product/:id", ti: "Product", sq: 1 };
  const appRows = (c: object, e: object[]) => rows({ k: "sk_northwind", c: { cs: "granted", v: "1.0.0", rl: "2.1.0+41", ...c }, e } as never, project, {}, 1_700_000_000_500, { ua: UA_APP });
  const STACK = (top: string, line: string) => `TypeError: x is undefined\n    at ${top} (App.js:${line})\n    at renderWithHooks (index.android.bundle:1:23456)\n    at beginWork (index.android.bundle:1:34567)\n    at performUnitOfWork (index.android.bundle:1:45678)`;

  it("an app batch fills platform, app_id, hostname, os_version, device_model", async () => {
    const [row] = await appRows({ ap }, [screen]);
    expect(row).toMatchObject({ platform: "ios", app_id: "com.example.Shop", hostname: "com.example.Shop", os: "iOS", os_version: "18.1", device_model: "iPhone15,2",
      device: "mobile", release: "2.1.0+41", path: "/product/:id", title: "Product" });
    const [tab] = await appRows({ ap: { id: "com.example.shop", pl: "android", os: "Android", osv: "14", dm: "Galaxy Tab S7" } }, [screen]);
    expect(tab).toMatchObject({ platform: "android", app_id: "com.example.shop", os: "Android", os_version: "14", device_model: "Galaxy Tab S7", device: "tablet" });
    const [ipad] = await appRows({ ap: { ...ap, dm: "iPad13,4" } }, [screen]);
    expect(ipad).toMatchObject({ device: "tablet" });
  });

  it("a web batch keeps platform web and no app columns", async () => {
    const { got } = await run({ ...batch, e: [...batch.e, { ...ev, t: "error", ts: 1_700_000_000_450, err: "TypeError: x", st: STACK("render", "12:5") }] });
    for (const row of got) for (const k of ["platform", "app_id", "os_version", "device_model", "error_stack"]) expect(row, k).not.toHaveProperty(k);
    // the column's default, 'web', fills it at the insert
    expect(got[0]).toMatchObject({ hostname: "northwind.io", os: "iOS", device: "mobile" });
  });

  it("an app error keeps its group across builds", async () => {
    const text = "TypeError: x is undefined";
    expect(appErrorHash(text, STACK("render", "12:5"))).toBe(appErrorHash(text, STACK("render", "14:9")));
    expect(appErrorHash(text, STACK("render", "12:5"))).not.toBe(appErrorHash(text, STACK("commitRoot", "12:5")));
    expect(appErrorHash(text, STACK("render", "12:5"))).not.toBe(appErrorHash("RangeError: too deep", STACK("render", "12:5")));
    // only the top three frames count
    expect(appErrorHash(text, STACK("render", "12:5"))).toBe(appErrorHash(text, STACK("render", "12:5").replace("performUnitOfWork", "workLoopSync")));
    // JavaScriptCore's frames (function@file:line:column) too
    expect(appErrorHash(text, "render@App.js:12:5\nmain@main.jsbundle:1:200")).toBe(appErrorHash(text, "render@App.js:14:9\nmain@main.jsbundle:1:300"));
    expect(appErrorHash(text)).toBe(hash64(text));
    const got = await appRows({ ap }, [
      { ...ev, t: "error", ts: 1_700_000_000_100, err: text, es: "App.js:12:5", st: STACK("render", "12:5") },
      { ...ev, t: "error", ts: 1_700_000_000_200, err: text, es: "App.js:14:9", st: STACK("render", "14:9") },
    ]);
    expect(got[0]).toMatchObject({ type: "error", name: "script_error", error_hash: appErrorHash(text, STACK("render", "12:5")), error_stack: STACK("render", "12:5") });
    expect(got[1]!.error_hash).toBe(got[0]!.error_hash);
  });

  it("an app error without a stack is grouped by its text and the file it was thrown in, not the line", async () => {
    const text = "Possible unhandled promise rejection";
    expect(appErrorHash(text, undefined, "Cart.js:12:5")).not.toBe(appErrorHash(text, undefined, "Checkout.js:12:5"));
    expect(appErrorHash(text, undefined, "Cart.js:12:5")).toBe(appErrorHash(text, undefined, "Cart.js:40:1"));
    expect(appErrorHash(text, undefined, "http://10.0.2.2:8081/src/Cart.js?platform=ios:12:5")).toBe(appErrorHash(text, undefined, "Cart.js:40:1"));
    const got = await appRows({ ap }, [
      { ...ev, t: "error", ts: 1_700_000_000_100, err: text, es: "Cart.js:12:5" },
      { ...ev, t: "error", ts: 1_700_000_000_200, err: text, es: "Checkout.js:12:5" },
      { ...ev, t: "error", ts: 1_700_000_000_300, err: text, es: "Cart.js:40:1" },
    ]);
    expect(got[0]!.error_hash).not.toBe(got[1]!.error_hash);
    expect(got[2]!.error_hash).toBe(got[0]!.error_hash);
  });

  it("a message line with an @ never takes a frame's place", () => {
    const text = "Error: Unable to resolve module @react-navigation/native";
    const frames = "render@App.js:12:5\nmain@main.jsbundle:1:200\nrun@main.jsbundle:1:300";
    // the message line is not a frame, so the three frames counted are the same with it or without it
    expect(appErrorHash(text, `${text}\n${frames}`)).toBe(appErrorHash(text, frames));
    expect(appErrorHash(text, `${text}\n${frames}\nlater@main.jsbundle:1:400`)).toBe(appErrorHash(text, frames));
    // JavaScriptCore's native frames still count
    expect(appErrorHash(text, "forEach@[native code]\nrender@App.js:12:5")).not.toBe(appErrorHash(text, "render@App.js:12:5"));
  });

  it("a long line of spaces is read in linear time", () => {
    // No stopwatch (a loaded CI runner took 1.1 s for 20 ms of work): each line eight times longer, up to 160,000
    // characters, costs about eight times as much (`growth` about 1). The backtracking pattern this replaced was
    // quadratic on these lines (`growth` about 8, and 800 ms for 20,000 spaces).
    const lines: ((n: number) => string)[] = [
      (n) => `at ${" ".repeat(n)}`, (n) => `at a${" ".repeat(n)}b`, (n) => `at a${" ".repeat(n)}`, (n) => "at ".repeat(n / 4),
    ];
    for (const make of lines) expect(growth(make, (line) => appErrorHash("x", line), 20_000), make(4)).toBeLessThan(3);
  }, SLOW_MS);

  it("error_stack is scrubbed and cut to 4096", async () => {
    // longer than the wire allows: rows() cuts what it keeps after the scrub, whatever reaches it
    const st = `Error: ann@example.com sk_live_a1B2c3D4e5F6g7H8i9J0 +380 50 123 45 67\n${"    at render (App.js:12:5)\n".repeat(200)}`;
    const [row] = await appRows({ ap }, [{ ...ev, t: "error", ts: 1_700_000_000_100, err: "Error", st }]);
    const stack = String(row!.error_stack);
    expect(stack.startsWith("Error: [email] sk_live_[token] [phone]\n    at render (App.js:12:5)")).toBe(true);
    expect(stack).not.toContain("ann@example.com");
    expect(stack.length).toBe(4096);
  });
});
