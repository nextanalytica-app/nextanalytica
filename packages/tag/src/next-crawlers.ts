/**
 * Sends AI crawler hits to nextanalytica from Next.js middleware (the read-visit-money chain, sender "next"). Call it in
 * `middleware.ts` and return your response as usual: for a request whose user agent is an AI bot's (`AI_CRAWLER_UA`) it
 * sends one hit to `POST /b` through `event.waitUntil`, so the visitor never waits, and a send that fails or takes over
 * 1 second is dropped. Any other request is never sent. Middleware runs before the route, so the hit has no status.
 *
 *   export function middleware(req: NextRequest, event: NextFetchEvent) {
 *     sendCrawlerHit(req, event, { serverKey: process.env.NEXTANALYTICA_SERVER_KEY });
 *     return NextResponse.next();
 *   }
 *
 * Pass the key from your own `middleware.ts`, as above: Next.js gives middleware the environment variables it finds
 * written as `process.env.NAME` in the code it bundles, and on Vercel's Edge runtime a read from inside a package may
 * not be one it finds. Without `serverKey`, the sender reads `NEXTANALYTICA_SERVER_KEY` itself where it can.
 *
 * The address: `x-forwarded-for` is never sent by default, since a client can write its first entry wherever a proxy
 * appends to it, and a borrowed bot name with a borrowed address would read as verified. On Vercel (`VERCEL` set) the
 * sender sends the address Vercel sets (`x-vercel-forwarded-for`, else `x-real-ip`); on Netlify (`NETLIFY` set),
 * `x-nf-client-connection-ip`. Anywhere else no address is sent, and the edge stores the hit as `unknown`, never
 * `verified`. Behind a proxy that overwrites a header with the client's address, pass `ip` to read it.
 *
 * Its own entry (`@nextanalytica/tag/next/crawlers`), not part of `./next`, which client components import.
 * Docs: https://nextanalytica.app/docs/tracking/ai-crawlers
 */
import { API_HOST } from "./index.js";
import { AI_CRAWLER_UA } from "./crawlers.js";
import { postCrawlerHit } from "./crawler-send.js";

/** The build has no Node types (`types: []`), and `process` may be missing at run time: declared here as it may be. */
declare const process: { env?: Record<string, string | undefined> } | undefined;

/** Whether the runtime has an env; each name is then read as `process.env.NAME`, the way Next.js finds it. */
const hasEnv = () => typeof process !== "undefined" && !!process && !!process.env;

/** The client's address as the platform the app runs on sets it, or undefined: never a header a client can write. */
function platformIp(req: Request): string | undefined {
  const h = (name: string) => req.headers.get(name)?.split(",")[0]?.trim() || undefined;
  if (hasEnv() && process!.env!.VERCEL) return h("x-vercel-forwarded-for") ?? h("x-real-ip");
  if (hasEnv() && process!.env!.NETLIFY) return h("x-nf-client-connection-ip");
  return undefined;
}

export function sendCrawlerHit(req: Request, event: { waitUntil(p: Promise<unknown>): void }, o: {
  serverKey?: string; apiHost?: string;
  /** The client's address, for a proxy that overwrites a header with it; by default only Vercel's and Netlify's own. */
  ip?: (req: Request) => string | undefined;
} = {}): void {
  const key = o.serverKey ?? (hasEnv() ? process!.env!.NEXTANALYTICA_SERVER_KEY : undefined);
  const ua = req.headers.get("user-agent") ?? "";
  if (!key || !AI_CRAWLER_UA.test(ua)) return;
  const { hostname: host, pathname: path } = new URL(req.url), ip = (o.ip ?? platformIp)(req);
  event.waitUntil(postCrawlerHit(`${o.apiHost ?? API_HOST}/b`, key, "next", { ts: Date.now(), host, path, ua, ...(ip ? { ip } : {}) }));
}
