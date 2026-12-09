import { ALIAS_CACHE, FILES, IMMUTABLE_CACHE, zPathOf } from "../../../packages/tracker/served.mjs";

/**
 * The tracker's files (`/t.js`, `/x.js`, `/v.js`, `/s.js`, `/a/<hash>.js`), served by the Worker (`run_worker_first` in
 * wrangler.toml) so each goes out as the build's own Brotli 11 or gzip 9 copy from `z/`, which the build proved decodes
 * to the file byte for byte. The body is sent as it is (`encodeBody: "manual"`), so nothing compresses it again, and an
 * `integrity` check in the browser still matches. Without a copy (an earlier release's `/a/` file) or an encoding the
 * visitor takes, it's the plain file. Every answer carries the cache and CORS headers here: `_headers` doesn't apply
 * to what a Worker sends.
 */
/** The static assets binding (`[assets] binding = "ASSETS"`). */
export type Assets = { fetch(req: Request): Promise<Response> };

const IMMUTABLE = /^\/a\/[\w-]{32}\.js$/;

/** The copy an `Accept-Encoding` takes: Brotli, then gzip, each only when named and not refused with `q=0`. */
export function encodingFor(accept: string | null): "br" | "gzip" | null {
  const taken = new Set<string>();
  for (const part of (accept ?? "").toLowerCase().split(",")) {
    const [name, ...params] = part.split(";").map((s) => s.trim());
    const q = params.find((p) => p.startsWith("q="));
    if (name && !(q && Number(q.slice(2)) === 0)) taken.add(name);
  }
  return taken.has("br") ? "br" : taken.has("gzip") ? "gzip" : null;
}

/** The answer for a tracker file, a 404 for `/z/*` asked directly, or null for any other path. */
export async function serveAsset(req: Request, url: URL, assets: Assets): Promise<Response | null> {
  const path = url.pathname;
  if (path.startsWith("/z/")) return new Response("Not found", { status: 404 });
  const alias = FILES.some((f) => path === `/${f}`);
  if (!alias && !IMMUTABLE.test(path)) return null;
  if (req.method !== "GET" && req.method !== "HEAD") return assets.fetch(req);
  const ours: Record<string, string> = {
    "cache-control": alias ? ALIAS_CACHE : IMMUTABLE_CACHE, "access-control-allow-origin": "*", "x-content-type-options": "nosniff", vary: "Accept-Encoding",
  };
  // A fresh request with only If-None-Match: the binding never sees the visitor's Accept-Encoding.
  const inm = req.headers.get("if-none-match");
  const ask = (p: string) => assets.fetch(new Request(new URL(p, url), { method: req.method, headers: inm ? { "if-none-match": inm } : {} }));
  // Cloudflare may replace the header a Worker sees; the visitor's own is then in cf.clientAcceptEncoding.
  const cf = (req as Request & { cf?: { clientAcceptEncoding?: string } }).cf;
  const enc = encodingFor(cf?.clientAcceptEncoding ?? req.headers.get("accept-encoding"));
  if (enc) {
    const r = await ask(zPathOf(path, enc));
    // Each encoding is its own representation, with the copy's own ETag (the binding's hash of the copy).
    const etag: Record<string, string> = r.headers.get("etag") ? { etag: r.headers.get("etag")! } : {};
    if (r.status === 304) return new Response(null, { status: 304, headers: { ...ours, ...etag } });
    if (r.ok) {
      return new Response(r.body, {
        status: 200, encodeBody: "manual",
        headers: { ...ours, ...etag, "content-type": "text/javascript; charset=utf-8", "content-encoding": enc },
      });
    }
    await r.body?.cancel();
  }
  const r = await ask(path);
  if (!r.ok && r.status !== 304) return r; // a 404 is never cached for a year
  const headers = new Headers(r.headers);
  for (const [k, v] of Object.entries(ours)) headers.set(k, v);
  return new Response(r.body, { status: r.status, headers });
}
