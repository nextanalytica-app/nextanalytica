/**
 * Reads a customer's page for the tag check (BACKLOG E4.2; DATA-ARCHITECTURE A21, §7.16): is our tag line in its HTML
 * with this project's key, and does its Content-Security-Policy let the tag run.
 *
 * The site is someone else's server, named by a customer, so the request is fenced (SSRF): https only, port 443, a host
 * by its name (never an IP, on any hop), at most 3 redirects, 8 seconds, 2 MB; and every address a host resolves to is
 * checked inside the connection's own DNS lookup, so a name that resolves to a private, loopback or link-local address
 * is refused even if it changes between checks (DNS rebinding).
 */
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request } from "node:https";
import { isIP } from "node:net";
import type { LookupFunction } from "node:net";
import { cspFixes, TAG_HOST } from "@nextanalytica/core/csp";

/** An address we never connect to: private, loopback, link-local, carrier-grade NAT, multicast, unspecified. */
export function privateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return privateAddress(v.slice(7));
  // unique local fc00::/7, link-local fe80::/10, site-local fec0::/10 (all of fe8–fef), multicast; and the ways to an
  // IPv4 address inside IPv6, NAT64 (64:ff9b::/96, 64:ff9b:1::/48) and 6to4 (2002::/16), refused whole (security review 2026-11-29)
  return v === "::" || v === "::1" || /^f[cd]/.test(v) || /^fe[89a-f]/.test(v) || v.startsWith("ff") || v.startsWith("64:ff9b:") || v.startsWith("2002:");
}

/** DNS lookup that refuses private addresses, for the connection itself. */
export const publicLookup: LookupFunction = (host, options, cb) => {
  dnsLookup(host, { ...options, all: true }, (err, addrs) => {
    if (err) return (cb as (e: Error | null, a: LookupAddress[] | string, f?: number) => void)(err, []);
    const list = addrs as LookupAddress[];
    const bad = list.find(a => privateAddress(a.address));
    if (bad || !list.length) return (cb as (e: Error | null, a: string, f?: number) => void)(Object.assign(new Error("That address isn't on the public internet."), { code: "EPRIVATE" }), "", 4);
    if ((options as { all?: boolean }).all) return (cb as (e: null, a: LookupAddress[]) => void)(null, list);
    (cb as (e: null, a: string, f: number) => void)(null, list[0]!.address, list[0]!.family);
  });
};

/**
 * Whether an address names its host by IP (the brackets of IPv6 taken off, as the connection does). Node connects to an
 * IP without calling the lookup above, so a host given as an IP is refused by name, never left to the lookup.
 */
export const ipHost = (u: URL) => isIP(u.hostname.replace(/^\[|\]$/g, "")) !== 0;

export interface Page { status: number; headers: Record<string, string | string[] | undefined>; body: string; url: string }

const TAG_CHECK_UA = "nextanalytica-tag-check/1 (+https://nextanalytica.app/security)";

/** One fenced GET (no redirects followed): the AI visibility check (apps/api aicheck.ts) reads pages with it too. */
export function get(url: URL, timeoutMs: number, maxBytes: number, ua = TAG_CHECK_UA): Promise<Page> {
  return new Promise((resolve, reject) => {
    // every hop, the redirects' too: the site's server chooses where they go
    if (url.protocol !== "https:" || (url.port && url.port !== "443") || ipHost(url)) return reject(new Error("Only a public host name, over https on port 443."));
    // 64 KB of headers: some sites send more than Node's 16 KB default (webflow.com's Content-Security-Policy), and
    // a page we can't parse would read as a site that doesn't answer
    const req = request(url, { method: "GET", lookup: publicLookup, timeout: timeoutMs, maxHeaderSize: 65_536, headers: { "user-agent": ua, accept: "text/html,text/plain,*/*" } }, res => {
      let size = 0; const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => { size += c.length; if (size > maxBytes) { res.destroy(); resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8"), url: url.href }); } else chunks.push(c); });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8"), url: url.href }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error(`The site didn't answer within ${timeoutMs / 1000} seconds.`)));
    req.on("error", reject);
    req.end();
  });
}

export interface SiteCheck {
  reachable: boolean;
  /** Our tag line is in the page's HTML (a component that adds it in the browser doesn't show here). */
  tagInHtml: boolean;
  /** …and it carries this project's key. */
  keyOk: boolean;
  /** CSP lines to add; empty when the policy lets the tag in. */
  cspFixes: string[];
  error: string | null;
}

/** Opens the site's home page and checks it. Never throws: a site we can't read is `reachable: false` with why. */
export async function checkSite(domain: string, key: string, o: { get?: (u: URL) => Promise<Page>; tagHost?: string } = {}): Promise<SiteCheck> {
  const tagHost = o.tagHost ?? TAG_HOST, tagPattern = tagHost.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const fetchPage = o.get ?? ((u: URL) => get(u, 8_000, 2_000_000));
  try {
    let url = new URL(`https://${domain}/`), page: Page | undefined;
    for (let hop = 0; hop <= 3; hop++) {
      page = await fetchPage(url);
      const loc = page.headers.location;
      if (page.status >= 300 && page.status < 400 && typeof loc === "string") { url = new URL(loc, url); continue; }
      break;
    }
    if (!page || page.status >= 300) return { reachable: false, tagInHtml: false, keyOk: false, cspFixes: [], error: `The site answered ${page?.status ?? "nothing"}.` };
    const header = page.headers["content-security-policy"];
    const metas = [...page.body.matchAll(/<meta[^>]+http-equiv=["']?content-security-policy["']?[^>]*>/gi)].map(m => /content=["']([^"']*)["']/i.exec(m[0])?.[1] ?? "");
    const tags = [...page.body.matchAll(new RegExp(`<script[^>]+src=["'][^"']*${tagPattern}/t\\.js[^"']*["'][^>]*>`, "gi"))].map(m => m[0]);
    return {
      reachable: true,
      tagInHtml: tags.length > 0,
      keyOk: tags.some(t => t.includes(`data-project="${key}"`) || t.includes(`data-project='${key}'`)),
      cspFixes: cspFixes([...(Array.isArray(header) ? header : header ? [header] : []), ...metas], tagHost),
      error: null,
    };
  } catch (e) {
    return { reachable: false, tagInHtml: false, keyOk: false, cspFixes: [], error: (e as Error).message.slice(0, 200) };
  }
}
