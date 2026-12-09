/** App batches: routed by the app id, development builds to signals, release builds verified then stored, the app's bot rules. */
import { describe, expect, it } from "vitest";
import type { AppContext } from "@nextanalytica/tracker";
import { collect, type ProjectEntry, type Row } from "../src/collect";
import { appVerifier, noter, signaler } from "../src/index";

const NOW = 1_700_000_000_500;
const SDK_UA = "nextanalytica-react-native/0.1.0 (Android 14; Pixel 8)";
const ios: AppContext = { id: "com.example.shop", pl: "ios", v: "1.4.0", b: "57", os: "iOS", osv: "17.5", dm: "iPhone15,2" };
const android: AppContext = { ...ios, pl: "android", os: "Android", osv: "14", dm: "Pixel 8" };
const entry: ProjectEntry = { projectId: "northwind", domain: "northwind.io", apps: [{ pl: "ios", id: "com.example.shop", verified: true }, { pl: "android", id: "com.example.shop", verified: true }] };

const body = (ap: AppContext, e: object[] = [{ t: "pageview", ts: NOW - 500, sid: "s1", vid: "v1", p: "/home", ti: "Home" }, { t: "error", ts: NOW - 400, sid: "s1", vid: "v1", p: "/home", err: "boom" }]) =>
  JSON.stringify({ k: "sk_northwind", c: { ap, rl: `${ap.v}+${ap.b}` }, e });

/** One app batch (no Origin, as React Native's fetch sends none) and everything the edge did with it. */
async function send(ap: AppContext, over: Record<string, unknown> = {}, project: ProjectEntry | null = entry, headers: Record<string, string> = {}) {
  const stored: Row[] = [], found: unknown[][] = [], apps: unknown[][] = [], seen: unknown[][] = [], signals: unknown[][] = [], charged: string[] = [];
  const r = await collect(new Request("https://t.nextanalytica.app/e", { method: "POST", body: typeof over.body === "string" ? over.body : body(ap), headers: { "content-type": "text/plain", ...headers } }), {
    lookup: async () => project, sink: async (rs) => void stored.push(...rs), now: NOW, ua: SDK_UA,
    verify: (...a) => void found.push(a), verifyApp: (...a) => void apps.push(a), seen: (...a) => void seen.push(a), signals: (...a) => void signals.push(a),
    limit: async (k) => { charged.push(k); return true; },
    ...over,
  });
  return { r, stored, found, apps, seen, signals, charged };
}

describe("app batches", () => {
  it("an unknown app is dropped: 204, nothing stored, nothing verified, not charged to the key's share", async () => {
    for (const [ap, project] of [
      [{ ...ios, id: "com.other.app" }, entry],
      [ios, { ...entry, apps: [{ pl: "android", id: "com.example.shop", verified: true }] }], // the id on the other platform only
      [ios, { projectId: "northwind", domain: "northwind.io" }], // a project with no apps
      [{ ...ios, dev: true }, { projectId: "other", domain: "other.io", apps: [{ pl: "ios", id: "com.other.app", verified: false }] }], // another project's key
    ] as [AppContext, ProjectEntry][]) {
      const got = await send(ap, {}, project);
      expect(got).toMatchObject({ r: { status: 204, rows: 0 }, stored: [], found: [], apps: [], seen: [], signals: [], charged: [] });
    }
  });

  it("an unknown key is dropped", async () => {
    expect(await send(ios, {}, null)).toMatchObject({ r: { status: 204, rows: 0 }, stored: [], apps: [], seen: [] });
  });

  it("the app id matches without case", async () => {
    expect((await send({ ...ios, id: "Com.Example.Shop" })).stored).toHaveLength(2);
    expect((await send(ios, {}, { ...entry, apps: [{ pl: "ios", id: "COM.example.shop", verified: true }] })).stored).toHaveLength(2);
  });

  it("rows carry the registered app id, not the case the app sent", async () => {
    const got = await send(ios, {}, { ...entry, apps: [{ pl: "ios", id: "com.example.Shop", verified: true }] });
    expect(got.stored.map((r) => [r.hostname, r.app_id])).toEqual([["com.example.Shop", "com.example.Shop"], ["com.example.Shop", "com.example.Shop"]]);
  });

  it("a development build is noted, not stored: seen and signals on <platform>.<app id> in lower case", async () => {
    const got = await send({ ...ios, id: "Com.Example.Shop", dev: true });
    expect(got).toMatchObject({ r: { status: 204, rows: 0 }, stored: [], apps: [], found: [] });
    expect(got.seen).toEqual([["sk_northwind", "ios.com.example.shop", "app", ["pageview", "error"]]]);
    expect(got.signals).toEqual([["sk_northwind", "ios.com.example.shop", [{ path: "/home", kind: "error", text: "boom" }], true]]);
  });

  it("a development build of an app not yet verified is noted and never verifies it", async () => {
    const got = await send({ ...android, dev: true }, {}, { ...entry, apps: [{ pl: "android", id: "com.example.shop", verified: false }] });
    expect(got).toMatchObject({ stored: [], apps: [], seen: [["sk_northwind", "android.com.example.shop", "app", ["pageview", "error"]]] });
  });

  it("the shares still apply to an app's batch", async () => {
    expect(await send({ ...ios, dev: true }, { limit: async () => false })).toMatchObject({ r: { status: 429 }, seen: [], stored: [] });
    expect(await send(ios, { keyIpLimit: async () => false, ip: "203.0.113.9", daySalt: async () => "salt" })).toMatchObject({ r: { status: 429 }, stored: [] });
  });

  it("the first release batch of an unverified app verifies it, nothing stored", async () => {
    const got = await send(ios, {}, { ...entry, apps: [{ pl: "ios", id: "com.example.shop", verified: false }] });
    expect(got).toMatchObject({ r: { status: 204, rows: 0 }, stored: [], found: [], seen: [] });
    expect(got.apps).toEqual([["sk_northwind", "ios", "com.example.shop"]]);
  });

  it("a verified app's batch is stored: platform, the app id as hostname, its release", async () => {
    const got = await send(ios);
    expect(got).toMatchObject({ r: { status: 204, rows: 2 }, apps: [], found: [], seen: [], signals: [], charged: ["sk_northwind"] });
    expect(got.stored[0]).toMatchObject({ project_id: "northwind", type: "pageview", platform: "ios", app_id: "com.example.shop", hostname: "com.example.shop", path: "/home", title: "Home", release: "1.4.0+57", os: "iOS", os_version: "17.5", device_model: "iPhone15,2", is_bot: 0 });
  });

  it("a verified app is stored though the project's own domain is still pending", async () => {
    const got = await send(ios, {}, { ...entry, pending: ["northwind.io"] });
    expect(got).toMatchObject({ found: [] });
    expect(got.stored).toHaveLength(2);
  });

  it("an app batch with the SDK user agent is not a bot; with ap and another user agent it is", async () => {
    const sdk = await send(android);
    expect(sdk.stored.map((r) => [r.is_bot, r.bot_name])).toEqual([[0, undefined], [0, undefined]]);
    const okhttp = await send(android, { ua: "okhttp/4.9" });
    expect(okhttp.stored[0]).toMatchObject({ is_bot: 1, bot_name: "Java HTTP client" });
    const none = await send(android, { ua: "" });
    expect(none.stored[0]).toMatchObject({ is_bot: 1, bot_name: "No user agent" });
  });

  it("the SDK's user agent on a batch without ap is still a bot", async () => {
    const stored: Row[] = [];
    await collect(new Request("https://t.nextanalytica.app/e", { method: "POST", body: JSON.stringify({ k: "sk_northwind", e: [{ t: "pageview", ts: NOW - 500, sid: "s1", vid: "v1", p: "/" }] }), headers: { origin: "https://northwind.io" } }), {
      lookup: async () => entry, sink: async (rs) => void stored.push(...rs), now: NOW, ua: SDK_UA });
    expect(stored[0]).toMatchObject({ is_bot: 1, bot_name: "nextanalytica" });
  });

  it("an app batch skips the fetch-metadata check, keeps the batch's other checks", async () => {
    // iOS 17's user agent expects Sec-Fetch-Mode; with ap and the SDK's own, it isn't asked
    expect((await send(ios, { ua: "nextanalytica-react-native/0.1.0 (iOS 17.5; iPhone15,2)" })).stored[0]).toMatchObject({ is_bot: 0 });
    const twoSessions = body(ios, [{ t: "pageview", ts: NOW - 500, sid: "s1", vid: "v1", p: "/a" }, { t: "pageview", ts: NOW - 400, sid: "s2", vid: "v1", p: "/b" }]);
    expect((await send(ios, { body: twoSessions })).stored[0]).toMatchObject({ is_bot: 1, bot_name: "Implausible: sessions" });
  });

  it("a datacenter network still flags an app batch", async () => {
    expect((await send(android, { asn: 16509 })).stored[0]).toMatchObject({ is_bot: 1, bot_name: "Amazon AWS" });
  });

  it("an app batch a browser sent (an Origin, or fetch metadata) is dropped before the shares, even for a verified app", async () => {
    const nothing = { r: { status: 204, rows: 0 }, stored: [], found: [], apps: [], seen: [], signals: [], charged: [] };
    for (const headers of [{ origin: "https://evil.example" }, { origin: "https://northwind.io" }, { "sec-fetch-mode": "cors" }, { "sec-fetch-site": "cross-site" }] as Record<string, string>[]) {
      expect(await send(ios, {}, entry, headers)).toMatchObject(nothing);
      expect(await send({ ...ios, dev: true }, {}, entry, headers)).toMatchObject(nothing);
      expect(await send(ios, {}, { ...entry, apps: [{ pl: "ios", id: "com.example.shop", verified: false }] }, headers)).toMatchObject(nothing);
    }
  });
});

describe("reports for apps", () => {
  const capture = () => {
    const calls: unknown[] = [], waits: Promise<unknown>[] = [];
    const f = (async (_u: string, init: RequestInit) => { calls.push(JSON.parse(String(init.body))); return new Response("{}"); }) as unknown as typeof fetch;
    return { calls, waits, f, ctx: { waitUntil: (p: Promise<unknown>) => void waits.push(p) }, env: { VERIFY_URL: "https://app.example/api/edge/verify", VERIFY_TOKEN: "s3cret" } };
  };

  it("appVerifier posts the key, kind app, platform and id, once a minute per key and app", async () => {
    const c = capture();
    let t = 2_000_000;
    const v = appVerifier(c.env, c.ctx, c.f, () => t);
    v("sk_a", "ios", "com.example.shop"); v("sk_a", "ios", "com.example.shop"); v("sk_a", "android", "com.example.shop");
    t += 60_001; v("sk_a", "ios", "com.example.shop");
    await Promise.all(c.waits);
    expect(c.calls).toEqual([
      { key: "sk_a", kind: "app", pl: "ios", id: "com.example.shop" },
      { key: "sk_a", kind: "app", pl: "android", id: "com.example.shop" },
      { key: "sk_a", kind: "app", pl: "ios", id: "com.example.shop" },
    ]);
  });

  it("an app's seen note has source app; its signals say app", async () => {
    const c = capture();
    noter(c.env, c.ctx, c.f, () => 3_000_000)("sk_a", "ios.com.example.shop", "app", ["pageview"]);
    const s = signaler(c.env, c.ctx, c.f, () => 3_000_000);
    const list = [{ path: "/home", kind: "error" as const, text: "boom" }];
    s("sk_a", "ios.com.example.shop", list, true);
    s("sk_a", "localhost", list);
    await Promise.all(c.waits);
    expect(c.calls).toEqual([
      { key: "sk_a", host: "ios.com.example.shop", kind: "seen", source: "app", kinds: ["pageview"] },
      { key: "sk_a", host: "ios.com.example.shop", kind: "signals", app: true, signals: list },
      { key: "sk_a", host: "localhost", kind: "signals", signals: list },
    ]);
  });
});
