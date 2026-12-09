/**
 * The one send the crawler senders share (Cloudflare Worker, Next.js middleware): one hit to `POST /b` with the server
 * key as a bearer, 1 second to answer, every failure swallowed. It returns the promise for the caller's `waitUntil`, so
 * the visitor never waits for it.
 */
/** The senders' own version, sent with every batch. */
const VERSION = "1.0.0";

export interface CrawlerHit { ts: number; host: string; path: string; status?: number; ua: string; ip?: string }

export function postCrawlerHit(url: string, key: string, sender: "cloudflare" | "next", hit: CrawlerHit): Promise<void> {
  return fetch(url, {
    method: "POST", signal: AbortSignal.timeout(1000),
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ sender, version: VERSION, hits: [hit] }),
  }).then(() => {}, () => {});
}
