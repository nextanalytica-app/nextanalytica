/**
 * The Cloudflare Worker that sends AI crawler hits to nextanalytica (the read-visit-money chain, sender "cloudflare").
 * It passes every request to the origin, returns the origin's response as it is, and, for a request whose user agent is
 * an AI bot's (`AI_CRAWLER_UA`), sends one hit to `POST /b` after the response, with `ctx.waitUntil`: the visitor never
 * waits for it, and a send that fails or takes over 1 second is dropped. Any other request is never sent.
 *
 * Deploy it with `src/worker.ts` in a Wrangler project, a route on `example.com/*` and the secret
 * `wrangler secret put NEXTANALYTICA_SERVER_KEY`:
 *
 *   export { default } from "@nextanalytica/tag/cloudflare/crawlers";
 *
 * The route must be set to fail open: on the Workers Free plan's 100,000 requests a day, a route that fails closed shows
 * error 1027 (https://developers.cloudflare.com/workers/platform/limits). Docs: https://nextanalytica.app/docs/tracking/ai-crawlers
 */
import { API_HOST } from "./index.js";
import { AI_CRAWLER_UA } from "./crawlers.js";
import { postCrawlerHit } from "./crawler-send.js";

export interface CrawlerEnv { NEXTANALYTICA_SERVER_KEY: string }
export interface CrawlerCtx { waitUntil(p: Promise<unknown>): void; passThroughOnException(): void }

export function crawlerWorker(o: { apiHost?: string } = {}) {
  const url = `${o.apiHost ?? API_HOST}/b`;
  return {
    async fetch(req: Request, env: CrawlerEnv, ctx: CrawlerCtx): Promise<Response> {
      // first, so an exception anywhere below sends the request on to the origin as if the Worker weren't there
      ctx.passThroughOnException();
      const res = await fetch(req);
      const ua = req.headers.get("user-agent") ?? "";
      if (!env.NEXTANALYTICA_SERVER_KEY || !AI_CRAWLER_UA.test(ua)) return res;
      const { hostname: host, pathname: path } = new URL(req.url), ip = req.headers.get("cf-connecting-ip");
      const hit = { ts: Date.now(), host, path, status: res.status, ua, ...(ip ? { ip } : {}) };
      ctx.waitUntil(postCrawlerHit(url, env.NEXTANALYTICA_SERVER_KEY, "cloudflare", hit));
      return res;
    },
  };
}

export default crawlerWorker();
