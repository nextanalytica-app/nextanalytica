/**
 * For the site's own server: renews the visitor's first-party id, so Safari keeps it for its full 13 months.
 *
 * Safari keeps a cookie a script writes for 7 days only, so a visitor who comes back after two weeks would be someone
 * new. A cookie the site's own server sets (from the site's own address) keeps its full time. t.js still makes the id,
 * and only after consent; this renews what it made, on every page, and never makes one: without `na_id` (no consent
 * yet, or a no) nothing is set. It marks the cookie with `na_s`, so t.js leaves it to the server.
 *
 * Next.js, `middleware.ts`:
 *
 *   import { NextResponse, type NextRequest } from "next/server";
 *   import { renew } from "@nextanalytica/tag/server";
 *   export function middleware(req: NextRequest) { const res = NextResponse.next(); renew(req, res.headers); return res; }
 *
 * SvelteKit, `src/hooks.server.ts`:
 *
 *   export const handle = async ({ event, resolve }) => { const res = await resolve(event); renew(event.request, res.headers); return res; };
 *
 * Any other server: `renewCookies(cookieHeader, host)` gives the `Set-Cookie` values to add to a page's response.
 * Behind a CDN, renew on your own server, not on ours: a cookie set from another company's address keeps Safari's
 * 7 days.
 */

/** 13 months, in seconds, as t.js keeps it. */
const KEEP = 34_214_400;

export interface RenewOptions {
  /** Add `Secure` (default true). Turn it off only for plain `http://` on your own machine. */
  secure?: boolean;
}

/** The `Set-Cookie` values that renew the visitor's id, or none when there's nothing of ours to renew. */
export function renewCookies(cookie: string | null | undefined, host: string, o: RenewOptions = {}): string[] {
  const jar = new Map<string, string>();
  for (const part of (cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) jar.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
  }
  const id = jar.get("na_id"), d = jar.get("na_d")?.toLowerCase();
  if (!id || !/^[\w-]{6,64}$/.test(id)) return [];
  const h = host.toLowerCase().replace(/:\d+$/, "");
  // the domain t.js found for the site, only if this host is under it (no copy on another domain, or on this host alone)
  if (d && (!/^[a-z0-9.-]+$/.test(d) || (h !== d && !h.endsWith(`.${d}`)))) return [];
  const tail = `; Max-Age=${KEEP}${d ? `; Domain=${d}` : ""}; Path=/; SameSite=Lax${o.secure === false ? "" : "; Secure"}`;
  return [`na_id=${id}${tail}`, ...(d ? [`na_d=${d}${tail}`] : []), `na_s=1${tail}`];
}

/** Renew on a page's response: for a page only, not for an image, a script or an API call. */
export function renew(request: Request, headers: Headers, o: RenewOptions = {}): void {
  const dest = request.headers.get("sec-fetch-dest");
  if (dest ? dest !== "document" : !(request.headers.get("accept") ?? "").includes("text/html")) return;
  const host = request.headers.get("host") ?? new URL(request.url).host;
  for (const c of renewCookies(request.headers.get("cookie"), host, o)) headers.append("set-cookie", c);
}
