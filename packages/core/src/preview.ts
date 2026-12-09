/**
 * The preview proxy's shared words: how a project's preview host is named, and the tickets that open it. The API
 * signs, the preview Worker checks, both with the same secret and Web Crypto, so this runs in Node and in a
 * Worker alike. Nothing here is secret but the secret.
 *
 * A project's preview host is `<key>-preview.<domain>`: one host per project, so one project's scripts never share storage with
 * another's, and the app's own origin is never theirs. The key is the secret's HMAC of the project's id, cut to 20
 * characters: it says nothing about the project, and can't be made up for another one.
 */
export const PREVIEW_TICKET_TTL = 10 * 60 * 1000;
/** The cookie the Worker sets on a preview host once a ticket is shown, renewed while it's used. */
export const PREVIEW_PASS_TTL = 30 * 60 * 1000;
export const PREVIEW_COOKIE = "__Host-na_preview";
/** The Worker's own paths on a preview host; a website's page there is never asked for. */
export const PREVIEW_ENTER = "/__na/enter";
export const PREVIEW_SCRIPT = "/__na/s.js";
/** The user agent the proxy fetches with; the tracker and our own counts skip it. */
export const PREVIEW_UA = "Mozilla/5.0 (compatible; NextanalyticaPreview/1.0; +https://nextanalytica.app/bot)";
/** What the injected script posts to the app, and the only messages the app's panel reads from the frame. */
export type PreviewMessage =
  | { type: "na-preview"; at: string; title: string }
  | { type: "na-preview-offsite"; host: string }
  | { type: "na-preview-form" }
  | { type: "na-preview-failed"; why: string };

// The Web platform's own, the same in Node and in a Worker; core carries no DOM or Node types, so they're named here.
declare const crypto: { subtle: {
  importKey(format: "raw", key: Uint8Array, algo: { name: "HMAC"; hash: "SHA-256" }, extractable: false, uses: ["sign"]): Promise<unknown>;
  sign(algo: "HMAC", key: unknown, data: Uint8Array): Promise<ArrayBuffer>;
} };
declare class TextEncoder { encode(s: string): Uint8Array }
declare class TextDecoder { decode(b: Uint8Array): string }
declare function btoa(s: string): string;
declare function atob(s: string): string;
declare class URL { constructor(url: string, base?: string); readonly href: string; readonly searchParams: { set(k: string, v: string): void } }

const enc = new TextEncoder();
const b64url = (b: ArrayBuffer | Uint8Array) => {
  const bytes = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = "";
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const unb64url = (s: string) => {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

async function hmac(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

/** Equal without saying where they differ. */
function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** The project's host key: 20 lowercase letters and digits, the same every time for the same secret. */
export async function previewKey(secret: string, projectId: string): Promise<string> {
  const h = await hmac(secret, `host:${projectId}`);
  let s = "";
  for (const x of h) s += x.toString(36).padStart(2, "0").slice(-2);
  return s.slice(0, 20);
}

export const previewHost = (key: string, domain: string) => `${key}-preview.${domain}`;
/** The key of a preview host on `domain`, or null for any other host. */
export function keyOfHost(host: string, domain: string): string | null {
  const m = /^([a-z0-9]{20})-preview\.(.+)$/.exec(host.toLowerCase());
  return m && m[2] === domain.toLowerCase() ? m[1]! : null;
}

/**
 * A signed pass: `kind` keeps a ticket (from the API, ten minutes, in a link) from being used as a cookie's pass (from
 * the Worker, thirty minutes) and the other way round. `k` is the host key, `u` the person, `e` when it ends (epoch ms).
 */
export type PreviewPass = { kind: "ticket" | "pass"; k: string; u: string; e: number };

export async function signPass(secret: string, p: PreviewPass): Promise<string> {
  const body = b64url(enc.encode(JSON.stringify(p)));
  return `${body}.${b64url(await hmac(secret, `preview:${body}`))}`;
}

/** The pass if it's ours, of that kind, for that host and not over; else null. */
export async function checkPass(secret: string, token: string | null | undefined, want: { kind: PreviewPass["kind"]; k: string }, now = Date.now()): Promise<PreviewPass | null> {
  if (!token || token.length > 600) return null;
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined) return null;
  if (!same(sig, b64url(await hmac(secret, `preview:${body}`)))) return null;
  let p: PreviewPass;
  try { p = JSON.parse(new TextDecoder().decode(unb64url(body))) as PreviewPass; } catch { return null; }
  if (p.kind !== want.kind || p.k !== want.k || typeof p.u !== "string" || typeof p.e !== "number" || p.e <= now) return null;
  return p;
}

/** The address a frame opens first: the ticket, and the page to land on (a path on the website, never another host). */
export const enterUrl = (host: string, ticket: string, path: string) =>
  `https://${host}${PREVIEW_ENTER}?t=${encodeURIComponent(ticket)}&to=${encodeURIComponent(safePath(path))}`;

/** A path on the website: starts with one slash; anything else is the home page. */
export const safePath = (p: string | null | undefined) => (p && p.startsWith("/") && !p.startsWith("//") && !p.startsWith("/\\") ? p : "/");

/**
 * A message from the Preview frame, if it is one of ours and well formed; anything else is null. The app checks who
 * sent it (the project's preview origin, that frame's window) before this; the words are still the page's, shown as text.
 */
export function readPreviewMessage(data: unknown): PreviewMessage | null {
  if (!data || typeof data !== "object") return null;
  const m = data as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : null);
  switch (m.type) {
    case "na-preview": { const at = text(m.at, 2_000); return at !== null && at.startsWith("/") ? { type: "na-preview", at, title: text(m.title, 200) ?? "" } : null; }
    case "na-preview-offsite": { const host = text(m.host, 120); return host ? { type: "na-preview-offsite", host } : null; }
    case "na-preview-form": return { type: "na-preview-form" };
    case "na-preview-failed": { const why = text(m.why, 400); return why ? { type: "na-preview-failed", why } : null; }
    default: return null;
  }
}

/** The ticket's address, landing on another page of the site. */
export function enterAt(url: string, path: string): string {
  const u = new URL(url);
  u.searchParams.set("to", safePath(path));
  return u.href;
}
