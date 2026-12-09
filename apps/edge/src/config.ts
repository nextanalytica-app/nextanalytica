import { checkConfig } from "@nextanalytica/tracker/config-check";
import { PROJECT_KEY } from "@nextanalytica/tracker/wire";
import { isDevHost } from "@nextanalytica/core/devhosts";
import { pageHost, type ProjectEntry } from "./collect";

/**
 * `GET /c?k=sk_…`: the project's tracker config, what its owner switched on in Settings → Tracking, for the script
 * to apply without a new line. It travels in the project key's entry (`config`, written by the API as the privacy settings
 * are) and is checked against its schema before it's served (config-check.ts): data only, at most 8 KB.
 *
 * Public by design, like the key: every visitor's browser reads it. An unknown or revoked key gets `{}`, the same as a
 * project with nothing switched on, so the answer tells a scraper nothing. Nothing about the request is kept.
 *
 * Cached: in the browser for 2 minutes (then used once more while it's fetched again), and per Cloudflare location for
 * 1 minute (`cache`), on top of KV's own minute; a change in Settings reaches every page within about 5 minutes.
 */
export const CONFIG_CACHE = { browser: 120, stale: 600, edge: 60 } as const;
const KEY = PROJECT_KEY;
const headers = (maxAge: number) => ({
  "content-type": "application/json", "access-control-allow-origin": "*", "x-content-type-options": "nosniff",
  "cache-control": maxAge ? `public, max-age=${maxAge}, stale-while-revalidate=${CONFIG_CACHE.stale}` : "no-store",
});

/** A per-location cache (Cloudflare's), keyed by the project key; absent, every request reads the entry. */
export type ConfigCache = { get(k: string): Promise<string | null>; put(k: string, body: string): Promise<void> };

export async function configResponse(url: URL, req: Request, d: { lookup: (key: string) => Promise<ProjectEntry | null>; cache?: ConfigCache }): Promise<Response> {
  const k = url.searchParams.get("k") ?? "";
  if (!KEY.test(k)) return new Response("{}", { status: 400, headers: headers(0) });
  // A development host (the page asking, by its Origin or Referer) has every page view measured for vitals, so a
  // few visits show a problem; the answer is its own, never cached, and the tag doesn't learn what a development host is.
  const host = pageHost(req);
  if (host && isDevHost(host)) {
    const project = await d.lookup(k);
    return new Response(JSON.stringify(project ? { ...checkConfig(project.config), vt: 100 } : {}), { status: 200, headers: headers(0) });
  }
  let body = await d.cache?.get(k).catch(() => null);
  if (!body) {
    const project = await d.lookup(k);
    body = JSON.stringify(project ? checkConfig(project.config) : {});
    await d.cache?.put(k, body).catch(() => undefined);
  }
  return new Response(body, { status: 200, headers: headers(CONFIG_CACHE.browser) });
}

/** Cloudflare's cache for the config, one minute per location (free; on workers.dev it holds nothing and KV answers). */
const cacheUrl = (k: string) => `https://config.nextanalytica.internal/${encodeURIComponent(k)}`;
export const configCache: ConfigCache = {
  get: async (k) => {
    if (typeof caches === "undefined") return null;
    const r = await caches.default.match(cacheUrl(k));
    return r ? r.text() : null;
  },
  put: async (k, body) => {
    if (typeof caches === "undefined") return;
    await caches.default.put(cacheUrl(k), new Response(body, { headers: { "cache-control": `public, max-age=${CONFIG_CACHE.edge}` } }));
  },
};
