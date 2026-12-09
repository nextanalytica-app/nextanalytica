import { describe, expect, it } from "vitest";
import { classify, collect, kafkaRest, memoryLimiter, type Row } from "../src/collect";
import worker from "../src/index";

const project = { projectId: "northwind", domain: "northwind.io" };
const batch = (e: object[] = [{ t: "pageview", ts: 1_700_000_000_000, sid: "s1", vid: "v1", p: "/pricing?x=1", r: "https://chatgpt.com/", d: "mobile" }]) => JSON.stringify({ k: "sk_northwind", e });
const req = (body: string, origin = "https://www.northwind.io") => new Request("https://t.nextanalytica.app/e", { method: "POST", body, headers: { origin, "content-type": "text/plain" } });

describe("the region a batch goes to", () => {
  it("is the project's: US for a US project, EU otherwise", async () => {
    const to: (string | undefined)[] = [];
    for (const region of ["us", "eu", undefined] as const)
      await collect(req(batch()), { lookup: async () => ({ ...project, ...(region ? { region } : {}) }), sink: async (_rs, r) => void to.push(r), now: 1_700_000_000_500 });
    expect(to).toEqual(["us", "eu", "eu"]);
  });
});

describe("the edge collector", () => {
  it("turns a batch into rows for the project, with channel and country, without the IP", async () => {
    const got: Row[][] = [];
    const r = await collect(req(batch()), { lookup: async (k) => (k === "sk_northwind" ? project : null), sink: async (rs) => void got.push(rs), now: 1_700_000_000_500, place: { country: "UA" }, ip: "203.0.113.77", daySalt: async () => "salt" });
    expect(r).toEqual({ status: 204, rows: 1 });
    expect(got[0]![0]).toMatchObject({ project_id: "northwind", type: "pageview", path: "/pricing", hostname: "www.northwind.io", channel: "AI assistants", ai_source: "chatgpt", country: "UA", device: "mobile", tz: "UTC", retention_days: 400 });
    expect(JSON.stringify(got)).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  });

  it("keeps the region, its code and the city Cloudflare gives, for a browser row and an app row", async () => {
    const place = { country: "UA", region: "Lviv", regionCode: "46", city: "Lviv" };
    const want = { region: "Lviv", region_code: "UA-46", city: "Lviv" };
    const got: Row[] = [];
    await collect(req(batch()), { lookup: async () => project, sink: async (rs) => void got.push(...rs), now: 1_700_000_000_500, place });
    expect(got[0]).toMatchObject(want);
    const app = JSON.stringify({ k: "sk_northwind", c: { ap: { id: "com.example.shop", pl: "ios", v: "1", b: "1", os: "iOS", osv: "17", dm: "iPhone15,2" } }, e: [{ t: "pageview", ts: 1_700_000_000_000, sid: "s1", vid: "v1", p: "/home" }] });
    const apps: Row[] = [];
    await collect(new Request("https://t.nextanalytica.app/e", { method: "POST", body: app, headers: { "content-type": "text/plain" } }),
      { lookup: async () => ({ ...project, apps: [{ pl: "ios", id: "com.example.shop", verified: true }] }), sink: async (rs) => void apps.push(...rs), now: 1_700_000_000_500, place, ua: "nextanalytica-react-native/0.1.0 (iOS 17; iPhone15,2)" });
    expect(apps[0]).toMatchObject(want);
  });

  it("checks the names: letters kept, markup, digits and long names dropped; the code needs a country and 1 to 3 letters or digits", async () => {
    const one = async (place: object) => {
      const got: Row[] = [];
      await collect(req(batch()), { lookup: async () => project, sink: async (rs) => void got.push(...rs), now: 1_700_000_000_500, place });
      return got[0] as Record<string, unknown>;
    };
    for (const city of ["Kraków", "N'Djamena", "Saint-Jean-sur-Richelieu", "St. John’s", "  Lviv  "]) expect((await one({ city }))["city"], city).toBe(city.trim());
    for (const city of ["<b>x", "12345", "a".repeat(81), "", " "]) expect((await one({ city, region: city }))["city"], city).toBeUndefined();
    expect((await one({ region: "<b>x" }))["region"]).toBeUndefined();
    expect((await one({ city: "a".repeat(80) }))["city"]).toBe("a".repeat(80));
    expect((await one({ country: undefined, regionCode: "46" }))["region_code"]).toBeUndefined();
    expect((await one({ country: "UA", regionCode: "4-6" }))["region_code"]).toBeUndefined();
    expect((await one({ country: "UA", regionCode: "ABCD" }))["region_code"]).toBeUndefined();
    expect((await one({ country: "UKR", regionCode: "46" }))["region_code"]).toBeUndefined();
    expect((await one({ country: "GB", regionCode: "ENG" }))["region_code"]).toBe("GB-ENG");
  });

  it("stamps the project's time zone and retention from its key's entry (UTC and 400 days when absent or unknown)", async () => {
    const one = async (entry: object) => {
      const got: Row[] = [];
      await collect(req(batch()), { lookup: async () => ({ ...project, ...entry }), sink: async (rs) => void got.push(...rs), now: 1_700_000_000_500 });
      return [got[0]!.tz, got[0]!.retention_days];
    };
    expect(await one({ tz: "Europe/Kyiv", retention_days: 400 })).toEqual(["Europe/Kyiv", 400]);
    expect(await one({})).toEqual(["UTC", 400]);
    expect(await one({ tz: "Mars/Olympus", retention_days: 0 })).toEqual(["UTC", 400]);
    expect(await one({ tz: 3, retention_days: 2.5 })).toEqual(["UTC", 400]);
  });

  it("drops a key used from another site, and an unknown key, without saying so", async () => {
    let sent = 0;
    const d = { lookup: async () => project, sink: async () => { sent++; } };
    expect(await collect(req(batch(), "https://evil.example"), d)).toEqual({ status: 204, rows: 0 });
    expect(await collect(req(batch()), { ...d, lookup: async () => null })).toEqual({ status: 204, rows: 0 });
    expect(sent).toBe(0);
  });

  it("limits each key: past its share a batch is turned away and nothing is sent", async () => {
    let sent = 0, now = 0;
    const limit = memoryLimiter(2, 60_000, () => now);
    const d = { lookup: async () => project, sink: async () => { sent++; }, limit };
    expect((await collect(req(batch()), d)).status).toBe(204);
    expect((await collect(req(batch()), d)).status).toBe(204);
    expect(await collect(req(batch()), d)).toEqual({ status: 429, rows: 0 });
    expect(sent).toBe(2);
    const other = JSON.stringify({ k: "sk_kava", e: [{ t: "pageview", ts: 1, sid: "s", vid: "v", p: "/" }] });
    expect((await collect(req(other, "https://kavaroasters.com"), { ...d, lookup: async () => ({ projectId: "kava", domain: "kavaroasters.com" }) })).status).toBe(204); // its own share
    now = 60_001;
    expect((await collect(req(batch()), d)).status).toBe(204); // a new minute
  });

  it("the Worker asks Cloudflare's rate limiter for the key only after the key and its page check out", async () => {
    const asked: string[] = [];
    const reads: string[] = [];
    const env = {
      KEYS: { get: async (k: string) => { reads.push(k); return project; } },
      KAFKA_REST_URL: "https://kafka.example", RATE_LIMITER: { limit: async ({ key }: { key: string }) => { asked.push(key); return { success: false }; } },
    };
    const r = await worker.fetch(req(batch()), env as never, { waitUntil: () => {} } as never);
    expect(r.status).toBe(429);
    expect(asked).toEqual(["sk_northwind"]);
    expect(reads).toEqual(["sk_northwind"]);
    // Another site's page never reaches the key's share.
    asked.length = 0;
    expect((await worker.fetch(req(batch(), "https://evil.example"), env as never, { waitUntil: () => {} } as never)).status).toBe(204);
    expect(asked).toEqual([]);
  });

  it("refuses what isn't a batch, and what's too big", async () => {
    const d = { lookup: async () => project, sink: async () => {} };
    expect((await collect(req("{nope"), d)).status).toBe(400);
    expect((await collect(req(JSON.stringify({ k: "sk_northwind", e: [{ t: "rm -rf", ts: 1, sid: "s", vid: "v", p: "/" }] })), d)).status).toBe(400);
    expect((await collect(req("x".repeat(70_000)), d)).status).toBe(413);
  });

  it("clamps a wrong clock to the edge's", async () => {
    const got: Row[] = [];
    await collect(req(batch([{ t: "click", ts: 1, sid: "s", vid: "v", p: "/", n: "tel" }])), { lookup: async () => project, sink: async (rs) => void got.push(...rs), now: 1_700_000_000_000 });
    expect(got[0]!.ts).toBe(new Date(1_700_000_000_000).toISOString());
  });

  it("names the channel", () => {
    expect(classify("")).toEqual({ channel: "Direct", ai_source: "" });
    expect(classify("https://www.google.com/").channel).toBe("Organic search");
    expect(classify("https://www.linkedin.com/feed").channel).toBe("Organic social");
    expect(classify("", { s: "newsletter", m: "email" }).channel).toBe("Email");
    expect(classify("https://www.perplexity.ai/search")).toEqual({ channel: "AI assistants", ai_source: "perplexity" });
  });

  it("a heard_from answer gets its assistant in props, never in ai_source: the visit keeps its own source", async () => {
    const got: Row[] = [];
    const run = (e: object[]) => collect(req(batch(e)), { lookup: async () => project, sink: async (rs) => void got.push(...rs), now: 1_700_000_000_500 });
    const at = { ts: 1_700_000_000_000, sid: "s1", vid: "v1", p: "/thanks" };
    await run([{ ...at, t: "pageview", sq: 1, r: "https://www.google.com/" }, { ...at, t: "custom", n: "heard_from", pr: { answer: "ChatGPT", heard_ai: "claude" } }]);
    expect(got[1]).toMatchObject({ type: "custom", name: "heard_from", props: { answer: "ChatGPT", heard_ai: "chatgpt" }, channel: "Organic search" });
    expect(got[1]!.ai_source).toBeUndefined();
    got.length = 0;
    await run([{ ...at, t: "pageview", sq: 1, r: "https://chatgpt.com/" }, { ...at, t: "custom", n: "heard_from", pr: { answer: "a friend" } }, { ...at, t: "custom", n: "signup", pr: { answer: "ChatGPT" } }]);
    expect(got[1]).toMatchObject({ props: { answer: "a friend", heard_ai: "" }, ai_source: "chatgpt" }); // still the visit's
    expect(got[2]!.props).toEqual({ answer: "ChatGPT" }); // only heard_from is read
  });

  it("the survey's answer: the choice of an assistant counts as one (ai) unless it names which; typed text loses emails and phone numbers; the order's ref as an order keeps it", async () => {
    const got: Row[] = [];
    const run = (e: object[]) => collect(req(batch(e)), { lookup: async () => project, sink: async (rs) => void got.push(...rs), now: 1_700_000_000_500 });
    const at = { ts: 1_700_000_000_000, sid: "s1", vid: "v1", p: "/thanks", t: "custom", n: "heard_from" };
    await run([
      { ...at, pr: { answer: "AI assistant", choice: "ai", conversion: "purchase", ref: "A-10492", lang: "en" } },
      { ...at, pr: { answer: "Perplexity told me", choice: "other", conversion: "purchase", lang: "en" } },
      { ...at, pr: { answer: "AI assistant", choice: "google", conversion: "purchase", lang: "en" } },
      { ...at, pr: { answer: "my friend ann@example.com, call +380 44 123 4567", choice: "other", conversion: "lead", lang: "uk" } },
      { ...at, pr: { answer: "Google search", choice: "google", conversion: "purchase", ref: "order:shop-1.myshopify.com:5512345678", lang: "en" } },
    ]);
    expect(got[0]!.props).toEqual({ answer: "AI assistant", choice: "ai", conversion: "purchase", ref: "A-10492", lang: "en", heard_ai: "ai" });
    expect(got[1]!.props).toMatchObject({ heard_ai: "perplexity" });
    expect(got[2]!.props).toMatchObject({ heard_ai: "" }); // only the choice says "an assistant", never the text alone
    const typed = (got[3]!.props as Record<string, string>).answer!;
    expect(typed).not.toContain("ann@example.com");
    expect(typed).not.toMatch(/123\s?4567/);
    expect(typed).toContain("my friend");
    expect(got[4]!.props).toMatchObject({ ref: "order:shop-1.myshopify.com:5512345678" });
  });

  it("posts to Kafka's REST proxy keyed by project", async () => {
    let call: { url: string; body: string } | undefined;
    const f = (async (url: string, init: RequestInit) => { call = { url, body: String(init.body) }; return Response.json({ offsets: [{ partition: 0, offset: 7 }] }); }) as unknown as typeof fetch;
    await kafkaRest("http://k:8082/", "events", undefined, f)([{ project_id: "northwind" } as Row]);
    expect(call!.url).toBe("http://k:8082/topics/events");
    expect(JSON.parse(call!.body).records[0].key).toBe("northwind");
  });

  // The proxy answers 200 for the request and puts the broker's word in the body. Redpanda's (v24.2.7, asked directly)
  // answers once for each partition it wrote to, Confluent's once for each record; a refusal has an error_code and no
  // offset. A 202 to the page after that would lose the events without a word.
  const answers = (body: unknown, status = 200) => (async () => (body === undefined ? new Response(null, { status }) : Response.json(body, { status }))) as unknown as typeof fetch;
  const two = [{ project_id: "northwind" }, { project_id: "northwind" }] as Row[];

  it("a 200 that refuses part of a batch fails the whole batch, so it is retried", async () => {
    // Redpanda's own answer to one small record and one too large
    const redpanda = answers({ offsets: [{ partition: 2, offset: 7 }, { partition: 1, error_code: 10, offset: -1 }] });
    await expect(kafkaRest("http://k:8082", "events", undefined, redpanda)(two)).rejects.toThrow("Kafka refused part of a batch of 2 records (error 10)");
    const confluent = answers({ offsets: [{ partition: 0, offset: 7, error_code: null, error: null }, { partition: null, offset: null, error_code: 10, error: "MESSAGE_TOO_LARGE" }] });
    await expect(kafkaRest("http://k:8082", "events", undefined, confluent)(two)).rejects.toThrow("Kafka refused part of a batch of 2 records (error 10)");
  });

  it("a 200 with no offsets it can read fails the batch", async () => {
    for (const body of [{ offsets: [] }, { offsets: "no" }, {}, undefined])
      await expect(kafkaRest("http://k:8082", "events", undefined, answers(body))(two)).rejects.toThrow("Kafka REST answered 200 without offsets");
  });

  it("takes both proxies' success: Redpanda's (one offset for a partition) and Confluent's (one for a record, error_code null)", async () => {
    await kafkaRest("http://k:8082", "events", undefined, answers({ offsets: [{ partition: 2, offset: 0 }] }))(two);
    await kafkaRest("http://k:8082", "events", undefined, answers({ offsets: [{ partition: 0, offset: 0, error_code: null, error: null }, { partition: 0, offset: 1, error_code: null, error: null }] }))(two);
  });

  it("still fails on a status that isn't 2xx", async () => {
    await expect(kafkaRest("http://k:8082", "events", undefined, answers({ error_code: 50302 }, 503))(two)).rejects.toThrow("Kafka REST answered 503");
  });
});

describe("the project's privacy settings, kept at the edge", () => {
  const send = async (headers: Record<string, string>, entry: object = {}, body = batch()) => {
    const got: Row[][] = [];
    const r = await collect(new Request("https://t.nextanalytica.app/e", { method: "POST", body, headers: { "content-type": "text/plain", ...headers } }),
      { lookup: async () => ({ ...project, ...entry }), sink: async (rs) => void got.push(rs), now: 1_700_000_000_500, ip: "203.0.113.77", ua: "Mozilla/5.0", daySalt: async () => "salt" });
    return { r, rows: got.flat() };
  };
  const at = { origin: "https://northwind.io" };

  it("No IP address is stored, whatever the entry says; the day's hash still counts the visitor", async () => {
    for (const entry of [{}, { keepIp: true }]) {
      const { rows } = await send(at, entry);
      expect(JSON.stringify(rows)).not.toMatch(/203\.0\.113/);
      expect(rows[0]!.visitor_id).toMatch(/^\d+$/);
    }
  });

  it("Honour Do Not Track and Global Privacy Control (on unless turned off): such a visit isn't counted at all", async () => {
    expect(await send({ ...at, dnt: "1" }).then((x) => x.r)).toEqual({ status: 204, rows: 0 });
    expect(await send({ ...at, "sec-gpc": "1" }).then((x) => x.r)).toEqual({ status: 204, rows: 0 });
    expect((await send({ ...at, dnt: "1" }, { dnt: false })).r.rows).toBe(1);
    expect((await send({ ...at, dnt: "0" })).r.rows).toBe(1);
  });

  it("Count visits from: the listed hosts and their subdomains, however typed; not localhost, nor copies elsewhere", async () => {
    const hosts = { hosts: ["https://www.northwind.io/", "northwind-shop.com"] };
    for (const o of ["https://northwind.io", "https://www.northwind.io", "https://blog.northwind.io", "https://eu.northwind-shop.com"]) expect((await send({ origin: o }, hosts)).r.rows, o).toBe(1);
    for (const o of ["http://localhost:3000", "https://northwind.io.evil.example", "https://copy-of-northwind.io", "https://northwind-shop.co"]) expect((await send({ origin: o }, hosts)).r.rows, o).toBe(0);
    // Without a list, the project's domain (its www either way) and its subdomains.
    expect((await send({ origin: "https://www.northwind.io" }, { domain: "www.northwind.io" })).r.rows).toBe(1);
    expect((await send({ origin: "https://northwind.io" }, { domain: "www.northwind.io" })).r.rows).toBe(1);
    // `Origin: null` can't be checked: any sandboxed frame anywhere sends it, so it's dropped unless the project says its
    // pages hide their origin.
    expect((await send({ origin: "null" })).r.rows).toBe(0);
    expect((await send({ origin: "null" }, { nullOrigin: true })).r.rows).toBe(1);
    expect((await send({ origin: "null", referer: "https://northwind.io/pricing" })).r.rows).toBe(1);
  });
});

describe("what a batch may cost", () => {
  it("a batch with no Origin (or Referer) from the project's own pages is dropped: browsers always send one on a POST", async () => {
    let sent = 0;
    const d = { lookup: async () => project, sink: async () => { sent++; } };
    expect(await collect(new Request("https://t.nextanalytica.app/e", { method: "POST", body: batch() }), d)).toEqual({ status: 204, rows: 0 });
    expect((await collect(new Request("https://t.nextanalytica.app/e", { method: "POST", body: batch(), headers: { referer: "https://northwind.io/pricing" } }), d)).rows).toBe(1);
    expect(sent).toBe(1);
  });
});


describe("the project's switches, enforced at the edge (the tag's first page view leaves before /c answers)", () => {
  const T = 1_700_000_000_000;
  const ev = (o: object) => ({ ts: T, sid: "s1", vid: "v1", p: "/pricing", ...o });
  const body = (e: object[], c?: object) => JSON.stringify({ k: "sk_northwind", ...(c ? { c } : {}), e });
  const send = async (config: unknown, b = batch(), entry: object = {}) => {
    const got: Row[] = [], found: unknown[][] = [];
    const r = await collect(req(b), { lookup: async () => ({ ...project, ...entry, ...(config === undefined ? {} : { config }) }), sink: async (rs) => void got.push(...rs), verify: (...a) => void found.push(a), now: T + 500 });
    return { r, rows: got, found };
  };

  it("a ck: false project: a batch without consent is dropped, a consented one kept", async () => {
    expect((await send({ ck: false })).r).toEqual({ status: 204, rows: 0 });
    expect((await send({ ck: false }, body([ev({ t: "pageview" })], { cs: "granted" }))).r).toEqual({ status: 204, rows: 1 });
  });

  it("cp: false strips where the visit came from at the edge too", async () => {
    const { rows } = await send({ cp: false }, body([ev({ t: "pageview", r: "https://chatgpt.com/", u: { s: "x" } })], { sr: "https://chatgpt.com/", su: { s: "x" } }));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.referrer_host).toBeUndefined();
    expect(rows[0]!.utm_source).toBeUndefined();
    expect(rows[0]!.ai_source).toBeUndefined();
  });

  it("switched-off kinds never reach a row", async () => {
    const all = body([ev({ t: "pageview" }), ev({ t: "click", n: "outbound", th: "x.com" }), ev({ t: "error", err: "boom" }), ev({ t: "form", n: "start", fi: "demo" }), ev({ t: "custom", n: "signup" })]);
    const { rows } = await send({ ob: false, er: false, cl: false, ce: false }, all);
    expect(rows.map((r) => r.type)).toEqual(["pageview"]);
    expect((await send({ ob: false, er: false, cl: false, ce: false }, body([ev({ t: "error", err: "boom" })]))).r).toEqual({ status: 204, rows: 0 });
  });

  it("an app's batch is unchanged by the browser's config", async () => {
    const ap = { id: "com.example.shop", pl: "ios", v: "1.4.0", b: "57" };
    const app = body([ev({ t: "pageview" }), ev({ t: "error", err: "boom" })], { ap, rl: "1.4.0+57" });
    const got: Row[] = [];
    const r = await collect(new Request("https://t.nextanalytica.app/e", { method: "POST", body: app, headers: { "content-type": "text/plain" } }), {
      lookup: async () => ({ ...project, apps: [{ pl: "ios" as const, id: "com.example.shop", verified: true }], config: { ck: false, er: false, cp: false } }),
      sink: async (rs) => void got.push(...rs), now: T + 500,
    });
    expect(r).toEqual({ status: 204, rows: 2 });
    expect(got.map((x) => x.type)).toEqual(["pageview", "error"]);
  });

  it("a pending host's first batch still verifies under ck: false", async () => {
    const { r, found } = await send({ ck: false }, batch(), { pending: ["northwind.io"] });
    expect(found).toEqual([["sk_northwind", "www.northwind.io"]]);
    expect(r.rows).toBe(0);
  });

  it("the retired keys change nothing", async () => {
    const b = body([ev({ t: "pageview", r: "https://google.com/" }), ev({ t: "error", ek: "request", err: "GET /api/a → 500" }), ev({ t: "click", n: "tel" })]);
    const without = (await send(undefined, b)).rows;
    expect(without).toHaveLength(3);
    expect((await send({ sq: ["q"], nr: false, fz: false }, b)).rows).toEqual(without);
  });
});
