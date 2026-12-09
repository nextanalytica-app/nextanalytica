import type { WireBatch } from "@nextanalytica/tracker";
import { sha64 } from "@nextanalytica/tracker/ids";
import { scrub, scrubUrl } from "@nextanalytica/tracker/scrub";
import { fromAppSdk } from "./bots";
import { parseUa } from "./ua";

/**
 * What a public key can cost a project. The key is in every page and
 * `Origin` is a header anyone outside a browser can set, so the edge can't prove a batch is real. It bounds what a sender
 * gets: bodies read only up to their limit, buckets per address before the key's own share, implausible batches flagged
 * so they never count toward the plan, and staff told when a bucket overflows. A determined sender with many addresses
 * and real browsers can still forge events; these bound the cost and the blast radius, they don't close it.
 */

/** A request body read as a stream and dropped past `max` bytes, with or without a Content-Length. */
export async function readCapped(req: Request, max: number): Promise<{ ok: true; text: string } | { ok: false; status: 400 | 413 }> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > max) return { ok: false, status: 413 };
  if (!req.body) return { ok: true, text: "" };
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      // Not awaited: on a clone, the cancel settles only once the other branch is cancelled too.
      if (size > max) { void reader.cancel().catch(() => undefined); return { ok: false, status: 413 }; }
      parts.push(value);
    }
  } catch { return { ok: false, status: 400 }; }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return { ok: true, text: new TextDecoder().decode(all) };
}

/**
 * The sender's address as a bucket counts it: an IPv4 address whole, an IPv6 address by its /64 (one subscriber's
 * network, which it can rotate within freely). Anything else, nothing (no bucket).
 */
export function netOf(ip: string): string {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return ip;
  if (!ip.includes(":") || !/^[0-9a-f:]+$/i.test(ip)) return "";
  const [head, tail] = ip.split("::");
  const a = head ? head.split(":") : [], b = tail ? tail.split(":") : [];
  const full = ip.includes("::") ? [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b] : a;
  if (full.length !== 8) return "";
  return `${full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, "").toLowerCase()).join(":")}::`;
}

/** A bucket's name for an address: a hash keyed by the day's salt, so no address is ever sent to the limiter. */
export async function ipKeyOf(ip: string | undefined, daySalt: ((date: string) => Promise<string>) | undefined, now: number): Promise<string | undefined> {
  const net = ip ? netOf(ip) : "";
  if (!net || !daySalt) return undefined;
  return sha64(await daySalt(new Date(now).toISOString().slice(0, 10)), "ip", net);
}

/** Tells staff (Workers Logs and the error tracker) that a bucket overflowed or a project is flooded: fixed words, no event content. */
export type Alarm = (kind: string, extra: Record<string, string>) => void;

/** At most one alarm per kind and project (or key) per window in this isolate, so a flood can't flood the error tracker too. */
export function throttled(send: Alarm, windowMs = 600_000, now: () => number = Date.now): Alarm {
  const last = new Map<string, number>();
  return (kind, extra) => {
    const id = `${kind}\u0000${extra.project ?? extra.key ?? ""}`, t = now(), was = last.get(id);
    if (was !== undefined && t - was < windowMs) return;
    if (last.size > 5_000) last.clear();
    last.set(id, t);
    send(kind, extra);
  };
}

/**
 * The key list read through a short per-isolate cache: found or not, an entry is kept a minute, so a flood of
 * made-up keys costs no more reads than one. KV itself is eventually consistent for about as long, so a rotated or
 * revoked key stops within the same minute it did before.
 */
export function cachedLookup<T>(read: (key: string) => Promise<T | null>, ttlMs = 60_000, now: () => number = Date.now) {
  const kept = new Map<string, { at: number; v: T | null }>();
  return async (key: string): Promise<T | null> => {
    const t = now(), hit = kept.get(key);
    if (hit && t - hit.at < ttlMs) return hit.v;
    const v = await read(key);
    if (kept.size > 5_000) kept.clear();
    kept.set(key, { at: t, v });
    return v;
  };
}

/**
 * Whether this browser sends Fetch Metadata (`Sec-Fetch-Mode`) on every request: Chromium since 80, Firefox since 90,
 * Safari and every iOS browser since 16.4 (WebKit). Older ones don't, so they aren't asked to.
 */
export function expectsFetchMetadata(ua: string): boolean {
  const u = parseUa(ua);
  const v = Number(u.browserVersion) || 0;
  if (u.os === "iOS" || u.os === "iPadOS") return (Number(u.osVersion) || 0) >= 17;
  if (u.browser === "Chrome" || u.browser === "Edge" || u.browser === "Opera") return v >= 80;
  if (u.browser === "Samsung Internet") return v >= 13;
  if (u.browser === "Firefox") return v >= 90;
  if (u.browser === "Safari") return v >= 17;
  return false;
}

/** Most orders one batch of our tracker can plausibly carry (a batch is one tab's last five seconds). */
const MAX_ORDERS = 3;
/** How far a clock may step back between two events of a batch, or before the session's start (a minute). */
const SKEW = 60_000;

/**
 * Why a batch can't have come from our tracker in a browser, or "". Our tracker sends one session per batch
 * (`core.ts`: a new session flushes first), at most two visitor ids (consent given mid-session turns the session's id
 * into the first-party one), events in the order they happened, none before the session began; and every modern browser sends
 * Fetch Metadata. Such a batch is kept but flagged (`is_bot`), so it never counts toward the plan, never shows in
 * reports and never reaches the agents. It raises the cost of forging; a careful forger can pass every rule.
 */
export function implausible(b: WireBatch, headers: Headers, ua: string): string {
  const sids = new Set(b.e.map((e) => e.sid)), vids = new Set(b.e.map((e) => e.vid));
  if (sids.size > 1) return "sessions";
  if (vids.size > 2) return "visitors";
  for (let i = 1; i < b.e.length; i++) if (b.e[i]!.ts < b.e[i - 1]!.ts - SKEW) return "order";
  const ss = b.c?.ss;
  if (ss && b.e.some((e) => e.ts < ss - SKEW)) return "before start";
  if (b.e.filter((e) => e.t === "order").length > MAX_ORDERS) return "orders";
  // Our app SDK's batch comes from no browser: no fetch metadata to ask for.
  if (!fromAppSdk(b, ua) && expectsFetchMetadata(ua) && !headers.get("sec-fetch-mode")) return "no fetch metadata";
  return "";
}

/**
 * Personal data and secrets out of a text the tracker sent, at the edge for older scripts and forged
 * batches: the tracker's own `scrub()` (`packages/tracker/src/scrub.ts`), one function for the browser and the
 * edge so they can't drift apart. Replaced: email addresses; JWTs, UUIDs and random-looking runs of 20+ letters and
 * digits; card-like digit runs.
 */
export const scrubText = scrub;
/** A page's path, the same way, and phone numbers out of it too (`scrubUrl`). */
export const scrubPath = scrubUrl;

/** The operator's block lists: comma-separated cut networks (as `cutIp` gives them) or keys. */
export const listOf = (x: string | undefined) => new Set((x ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));

/**
 * The key a body names, for the block list only (the body is checked properly by `collect`). It runs before every
 * bucket, so it reads a copy under the same 64 KB cap as `collect`: a larger body names no key here and `collect`
 * refuses it with a 413 anyway.
 */
export async function keyIn(req: Request, max = 65_536): Promise<string> {
  const r = await readCapped(req.clone(), max);
  if (!r.ok) return "";
  try { return String((JSON.parse(r.text) as { k?: unknown }).k ?? ""); } catch { return ""; }
}
