/**
 * A fetch for servers a customer names (their own Odoo): the address is someone else's, so the request is fenced the
 * way the tag check is (sitecheck.ts, SSRF): https only, port 443, no user or password in the address, no redirects,
 * a time limit and a size limit; and every address the host resolves to is checked inside the connection's own DNS
 * lookup, so a name that resolves to a private, loopback or link-local address is refused even if it changes between
 * calls (DNS rebinding). Our own containers (postgres, clickhouse) are never reachable through it.
 */
import { request } from "node:https";
import { isIP } from "node:net";
import { publicLookup } from "./sitecheck.ts";

const MAX_BYTES = 20 * 1024 * 1024;

/** The address as we may call it, or why not: https, a public name with a dot, the default port, no credentials. */
export function publicHttpsUrl(raw: string): URL {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new Error("That isn't a web address. Copy it from your browser's address bar."); }
  if (u.protocol !== "https:") throw new Error("The address must start with https://");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (u.username || u.password || u.port && u.port !== "443" || isIP(host) || !host.includes(".") || /\.(local|internal|localhost)$/i.test(host))
    throw new Error("Use your server's public https address, like https://yourcompany.odoo.com");
  return u;
}

/** fetch's shape over a fenced https request; the body is read whole (at most 20 MB). */
export const publicFetch = ((input: string | URL, init: RequestInit = {}) => new Promise<Response>((resolve, reject) => {
  let u: URL;
  try { u = publicHttpsUrl(String(input)); } catch (e) { return reject(e); }
  const headers = Object.fromEntries(new Headers(init.headers).entries());
  const req = request(u, { method: init.method ?? "GET", headers, lookup: publicLookup, timeout: 30_000 }, res => {
    const chunks: Buffer[] = [];
    let size = 0;
    res.on("data", (c: Buffer) => { size += c.length; if (size > MAX_BYTES) { req.destroy(new Error("The server's answer is too large")); return; } chunks.push(c); });
    res.on("end", () => {
      const h = new Headers();
      for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) h.set(k, Array.isArray(v) ? v.join(", ") : String(v));
      const status = res.statusCode ?? 502;
      resolve(new Response([101, 204, 205, 304].includes(status) ? null : Buffer.concat(chunks), { status, headers: h }));
    });
    res.on("error", reject);
  });
  req.on("timeout", () => req.destroy(new Error("The server didn't answer in 30 seconds")));
  req.on("error", (e: Error & { code?: string }) => reject(e.code === "EPRIVATE" ? new Error("That address isn't on the public internet.") : e));
  init.signal?.addEventListener("abort", () => req.destroy(new Error("aborted")));
  if (init.body != null) req.write(typeof init.body === "string" ? init.body : String(init.body));
  req.end();
})) as typeof fetch;
