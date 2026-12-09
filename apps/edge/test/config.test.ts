import { describe, expect, it } from "vitest";
import type { ProjectEntry } from "../src/collect";
import { CONFIG_CACHE, configResponse, type ConfigCache } from "../src/config";
import worker from "../src/index";

/**
 * `GET /c`: the project's tracker config, from its key's entry, checked before it's served, public and
 * cached; one key's config never another's.
 */
const entries: Record<string, ProjectEntry> = {
  sk_northwind: { projectId: "northwind", domain: "northwind.io", config: { ck: false, vt: 25, g: [{ n: "signup", u: "/thanks" }, { n: "bad", s: "input:checked" }], html: "<script>alert(1)</script>" } },
  sk_kava: { projectId: "kava", domain: "kava.coffee", config: { cmp: true, sq: ["q"] } },
  sk_plain: { projectId: "plain", domain: "plain.example" },
};
const lookup = async (k: string) => entries[k] ?? null;
const get = (k: string) => new URL(`https://t.nextanalytica.app/c?k=${k}`);
const from = (origin?: string) => new Request("https://t.nextanalytica.app/c", origin ? { headers: { origin } } : {});

describe("the tracker's config at the edge", () => {
  it("serves each key its own project's config, checked: bad fields and unknown keys dropped", async () => {
    const r = await configResponse(get("sk_northwind"), from(), { lookup });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ck: false, vt: 25, g: [{ n: "signup", u: "/thanks" }] });
    expect(await (await configResponse(get("sk_kava"), from(), { lookup })).json()).toEqual({ cmp: true, sq: ["q"] });
  });

  it("an unknown or revoked key and a project with nothing switched on get the same {}; a malformed key 400", async () => {
    for (const k of ["sk_nobody", "sk_plain"]) expect(await (await configResponse(get(k), from(), { lookup })).text()).toBe("{}");
    const bad = await configResponse(get("../etc"), from(), { lookup });
    expect(bad.status).toBe(400);
    expect(bad.headers.get("cache-control")).toBe("no-store");
  });

  it("is JSON, readable from any site, never sniffed as anything else, and cached minutes", async () => {
    const r = await configResponse(get("sk_kava"), from(), { lookup });
    expect(r.headers.get("content-type")).toBe("application/json");
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("cache-control")).toBe(`public, max-age=${CONFIG_CACHE.browser}, stale-while-revalidate=${CONFIG_CACHE.stale}`);
  });

  it("a location's cache answers by key, so one project's config is never another's", async () => {
    const m = new Map<string, string>(), cache: ConfigCache = { get: async (k) => m.get(k) ?? null, put: async (k, b) => void m.set(k, b) };
    let reads = 0;
    const counted = async (k: string) => { reads++; return lookup(k); };
    await configResponse(get("sk_northwind"), from(), { lookup: counted, cache });
    await configResponse(get("sk_kava"), from(), { lookup: counted, cache });
    expect(JSON.parse((await (await configResponse(get("sk_kava"), from(), { lookup: counted, cache })).text()))).toEqual({ cmp: true, sq: ["q"] });
    expect(reads).toBe(2);
    expect([...m.keys()].sort()).toEqual(["sk_kava", "sk_northwind"]);
  });

  it("the Worker answers GET /c from its KV entries", async () => {
    const env = { KEYS: { get: async (k: string) => entries[k] ?? null } } as never;
    const r = await worker.fetch(new Request("https://t.nextanalytica.app/c?k=sk_kava"), env, {} as never);
    expect(await r.json()).toEqual({ cmp: true, sq: ["q"] });
  });

  it("/c from a development host samples every vital, uncached; a real site gets the project's own", async () => {
    const m = new Map<string, string>(), cache: ConfigCache = { get: async (k) => m.get(k) ?? null, put: async (k, b) => void m.set(k, b) };
    const dev = await configResponse(get("sk_northwind"), from("http://localhost:5173"), { lookup, cache });
    expect(await dev.json()).toEqual({ ck: false, vt: 100, g: [{ n: "signup", u: "/thanks" }] });
    expect(dev.headers.get("cache-control")).toBe("no-store");
    expect(m.size).toBe(0);
    m.set("sk_northwind", JSON.stringify({ vt: 25 }));
    expect(await (await configResponse(get("sk_northwind"), from("http://localhost:5173"), { lookup, cache })).json()).toMatchObject({ vt: 100 });
    expect(await (await configResponse(get("sk_northwind"), from("https://northwind.io"), { lookup, cache })).json()).toEqual({ vt: 25 });
    expect(await (await configResponse(get("sk_plain"), from("http://localhost:5173"), { lookup })).json()).toEqual({ vt: 100 });
    expect(await (await configResponse(get("sk_nobody"), from("http://localhost:5173"), { lookup })).text()).toBe("{}");
  });
});
