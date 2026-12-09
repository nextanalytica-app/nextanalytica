import type { AppContext, WireBatch, WireEvent } from "@nextanalytica/tracker";
import { checkBatch } from "@nextanalytica/tracker/wire-check";
import { effective, trim, type Effective } from "@nextanalytica/tracker/config";
import { checkConfig } from "@nextanalytica/tracker/config-check";
import { hash64, sha64 } from "@nextanalytica/tracker/ids";
import { botVerdict, fromAppSdk } from "./bots";
import { classify, heardAi, hostOf } from "./channels";
import { phoneScrub } from "@nextanalytica/core/personal-scrub";
import { implausible, ipKeyOf, readCapped, scrubPath, scrubText, type Alarm } from "./guard";
import { isDevHost } from "@nextanalytica/core/devhosts";
import { DEFAULT_RETENTION_DAYS } from "@nextanalytica/core/retention";
import { devSignals, type Signals } from "./devsignals";
import { deviceOf, parseUa } from "./ua";

/**
 * The collector: what the edge does with a batch from the tracker. It checks the batch and that the project key is
 * real and used from the project's own domain, turns each event into a row of the v1 `events` table
 * (services/ingest/schema.sql; DATA-ARCHITECTURE §7.2, §7.3): the project, the time it arrived, the channel and AI
 * assistant (channels.ts), the country from Cloudflare's view of the IP, the device, browser and OS from the user agent,
 * bot flags, the daily visitor hash, the project's time zone and retention. The IP and the user agent are used here, in
 * memory, and never stored. Rows go to Kafka keyed by project, so one project's events stay in order on one partition.
 * The ingest adds the project's `day`, the event's id, the folded route and the person.
 *
 * What the answer means. 204 says the request was well-formed and accepted for delivery. It does not say the event is
 * stored: delivery runs after the answer (delivery.ts), retries for about 26 seconds, then reports the loss; and a
 * request the project doesn't store (an unknown key, another site's page, a development host, a pending domain's first
 * page view, Do Not Track or GPC, a switched-off setting, sampling) answers 204 too, so the answer tells a scraper
 * nothing. To check that one event is stored, ask `check_event`.
 */
/**
 * The project's settings travel with its key: `tz` (the project's time zone, an IANA name; absent, UTC) and
 * `retention_days` (how long its rows are kept; absent, the default 400, DEFAULT_RETENTION_DAYS), `dnt` (honour Do Not
 * Track and Global Privacy Control; absent means yes), `hosts` ("Count visits from": exact names, each with its www,
 * `*.name` for every subdomain; absent, the project's domain).
 */
export type ProjectEntry = { projectId: string;
  /** The project's domain; absent for a project that has none yet (then no page host matches). */
  domain?: string;
  /** False: not live yet, its server events are noted, not stored. Absent counts as live (entries predate the field). */
  live?: boolean; salt?: string; dnt?: boolean; hosts?: string[]; sample?: Sample;
  /** Hosts whose tag isn't verified yet: their batches are a check only, nothing is stored (§7.16 step 3). */
  pending?: string[];
  /** The project's mobile apps (platform, app id) and whether each has been seen. */
  apps?: { pl: "ios" | "android"; id: string; verified: boolean }[];
  /** The project's time zone (§7.1 rule 2): every `day` is the project's own. */
  tz?: string;
  /** How many days the project's rows are kept (§7.10). */
  retention_days?: number;
  /** The tracker's remote config: unchecked as stored; `checkConfig` before it's served or relied on. */
  config?: unknown;
  /**
   * The project counts batches sent with `Origin: null` and no Referer (Settings → Tracking, "Pages that hide where
   * they are"), for a project whose pages use `Referrer-Policy: no-referrer`. Absent, they're dropped: any sandboxed frame
   * on any page sends exactly that.
   */
  nullOrigin?: boolean;
  /** Where the project's data lives (A35): its batches go to that region's ingest only. Absent: "eu". */
  region?: Region;
};
export type Region = "eu" | "us";
/**
 * The project's organisation is over its plan's events for this month, so 1 visitor in `rate` is kept.
 * Set by the API's hourly sweep with the month it holds for (UTC calendar month, as Billing counts); a rule of another
 * month is ignored, so a new month starts whole even before the sweep clears it.
 */
export type Sample = { month: string; rate: number };
/** A row of the v1 `events` table, plus `tz` and the identity fields the ingest reads; empty values are left out. */
export type Row = Cols & { project_id: string; ts: string; type: string };
type Cols = Record<string, string | number | Record<string, string> | undefined>;
/** Cloudflare's view of where the visitor is: the country, region (with its code) and city, each only if it looks like a place. */
export type Place = { country?: string; region?: string; regionCode?: string; city?: string };

/** A region or city name: trimmed, letters first, at most 80 characters (a longer one is dropped, not cut). */
const placeName = (x?: string) => { const t = x?.trim(); return t && t.length <= 80 && /^[\p{L}\p{M}][\p{L}\p{M}\s.'’-]*$/u.test(t) ? t : undefined; };

const DAY = 86_400_000;
export { hash64 } from "@nextanalytica/tracker/ids";
/** The visit's channel and AI assistant. */
export { classify };

/** The project's time zone, if the runtime knows it; else UTC. */
export function projectTz(project: Pick<ProjectEntry, "tz">): string {
  const tz = project.tz;
  if (!tz || typeof tz !== "string") return "UTC";
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); return tz; } catch { return "UTC"; }
}
/** The project's retention in days: a whole number from 1 to 65,535; else the default 400. */
export const projectRetention = (project: Pick<ProjectEntry, "retention_days">) => {
  const r = project.retention_days;
  return typeof r === "number" && Number.isInteger(r) && r >= 1 && r <= 65_535 ? r : DEFAULT_RETENTION_DAYS;
};

/** The owner's IP rule for block lists: IPv4 with its last octet zeroed, IPv6 cut to /48; anything else, nothing. Never stored. */
export function cutIp(ip: string): string {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return ip.replace(/\.\d{1,3}$/, ".0");
  if (!ip.includes(":") || !/^[0-9a-f:]+$/i.test(ip)) return "";
  const [head, tail] = ip.split("::");
  const a = head ? head.split(":") : [], b = tail !== undefined && tail ? tail.split(":") : [];
  const full = ip.includes("::") ? [...a, ...Array(8 - a.length - b.length).fill("0"), ...b] : a;
  if (full.length !== 8) return "";
  return `${full.slice(0, 3).map((x) => x.replace(/^0+(?=.)/, "").toLowerCase()).join(":")}::`;
}

/** A text the tracker sent, scrubbed (`scrubText`'s integration point is in guard.ts). */
const sc = (x: string | undefined) => (x === undefined ? undefined : scrubText(x));
/**
 * Free text a person may have typed or a page may show: scrubbed, and its phone numbers taken out by
 * the server's own rule (`phoneScrub`). Only the page title, an error, a field's label and property values: never a
 * path, a form id, a referrer or a campaign tag, which reports group by.
 */
const free = (x: string) => phoneScrub(scrubText(x));
const scFree = (x: string | undefined) => (x === undefined ? undefined : free(x));
/**
 * An order's reference, scrubbed, except the Shopify pixel's `order:<shop>.myshopify.com:<order id>`: the pulled order's
 * own reference (`src_revenue.ref_id`), whose number is Shopify's id, not something a person typed.
 */
const SHOPIFY_ORDER = /^order:[a-z0-9][a-z0-9-]*\.myshopify\.com:\d{1,20}$/;
const orderRef = (x: string | undefined) => (x !== undefined && SHOPIFY_ORDER.test(x) ? x : sc(x));
/**
 * The ids folded out of a path, as the ingest's Route() does for routes: numbers, UUIDs, long hex runs with a digit and
 * what the scrub replaced (`[token]`, `[email]`, `[number]`) become `:id`. Words and slugs stay.
 */
export const route = (path: string) => path.split("/").map((x) =>
  /^\d+$/.test(x) || /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(x) || (/^[\da-f]{12,}$/i.test(x) && /\d/.test(x)) || /^\[.*\]$/.test(x) ? ":id" : x).join("/");
/** A map of texts the project sent (event or group properties), each value scrubbed as free text; the keys are the project's own names and stay. */
const scMap = (m: Record<string, string> | undefined) => (m ? Object.fromEntries(Object.entries(m).map(([k, v]) => [k, free(String(v))])) : undefined);
/**
 * Person properties, sent on purpose with identify or set: an email address alone is kept (§7.18 allows emails and names
 * as person properties the site sends); anything else is scrubbed like other free text.
 */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const personMap = (m: Record<string, string> | undefined) => (m ? Object.fromEntries(Object.entries(m).map(([k, v]) => [k, EMAIL.test(v) ? v : free(String(v))])) : undefined);
const clean = (o: Cols): Row => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== "" && !(typeof v === "object" && !Object.keys(v).length))) as Row;
/** Money as the column keeps it: millionths of the currency's unit. */
const micros = (v: number | undefined) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 1e6) : undefined);

/**
 * What the request says beyond the batch, used in memory and never stored: the IP, the user agent (undefined: not
 * known, as in tests; empty: the browser sent none), the day's salt, the network's ASN (Cloudflare's `cf.asn`), and the
 * page's host from its Origin.
 */
export type Extra = { ip?: string; ua?: string; daySalt?: (date: string) => Promise<string>; asn?: number; host?: string };
/** The buckets a request is counted in, each a `Limit`: the address's across keys, the address's at this key, the key's. */
export type Buckets = { ipLimit?: Limit; keyIpLimit?: Limit; limit?: Limit; alarm?: Alarm };

/** The identity events only a consented visitor sends (§7.18). */
const IDENTITY = new Set(["identify", "group", "set"]);

/** A file's name without its path, query, line and column: `http://host/src/App.js?x=1:12:5` is `App.js`. */
const fileName = (file: string) => file.replace(/(?::\d+){1,2}$/, "").replace(/[?#].*$/, "").split("/").pop() ?? "";
/**
 * A stack frame's function and file's name, from V8's and Hermes' `at fn (file:1:2)` and `at file:1:2`, or
 * JavaScriptCore's `fn@file:1:2` (whose file must end in a line number or be native code, so a message line with an @
 * isn't one). Undefined for any other line. Read by index, not a backtracking pattern, so a long line costs its length.
 */
function frameOf(line: string): string | undefined {
  const l = line.trim();
  if (l.startsWith("at ")) {
    const rest = l.slice(3).trimStart(), open = rest.indexOf(" (");
    return open >= 0 && rest.endsWith(")") ? `${rest.slice(0, open)} ${fileName(rest.slice(open + 2, -1))}` : ` ${fileName(rest)}`;
  }
  const at = l.indexOf("@");
  if (at < 0) return undefined;
  const file = l.slice(at + 1);
  return /:\d+(?::\d+)?$/.test(file) || file === "native" || file === "[native code]" ? `${l.slice(0, at)} ${fileName(file)}` : undefined;
}
/**
 * The group of an app error, the same across builds: its text and the top three frames of its stack, each its function
 * and its file's name, without the line and column (which move with every build). Without a stack, the text and the
 * name of the file it was thrown in (`es`), so the same text from two files is two errors.
 */
export function appErrorHash(text: string, stack?: string, es?: string): string {
  const frames = (stack ?? "").split("\n").flatMap((line) => frameOf(line) ?? []).slice(0, 3);
  return hash64([text, ...(frames.length ? frames : es ? [fileName(es)] : [])].join("\n"));
}

/**
 * A `heard_from` event's props: every value scrubbed as free text (the typed answer loses emails and phone numbers),
 * and `heard_ai`, the assistant the answer names. The post-conversion survey's choice `ai` ("ChatGPT or another AI
 * assistant") names none, so it is `ai`: an assistant, which one unsaid. The survey's `ref`, an order's reference, is
 * scrubbed as an order's is, so it equals the order row's `order_ref`.
 */
const heardFrom = (pr: Record<string, string> | undefined) => {
  const named = heardAi(pr?.answer ?? "");
  return { ...scMap(pr), ...(pr?.ref === undefined ? {} : { ref: orderRef(pr.ref)! }), heard_ai: named || (pr?.choice === "ai" ? "ai" : "") };
};

/** The columns one event fills beyond the visit's, by its type; `app`, the app it comes from, if any. */
function eventColumns(e: WireEvent, app?: AppContext): Cols {
  switch (e.t) {
    case "pageview": return { title: scFree(e.ti), status: e.ps };
    case "leave": return { scroll_pct: e.md === undefined ? undefined : Math.max(0, Math.min(100, Math.round(e.md))), engaged_ms: e.ms === undefined ? undefined : Math.round(e.ms) };
    case "click": return { name: e.n, target_host: e.th?.toLowerCase(), file_ext: e.fx?.toLowerCase() };
    case "form": return { name: e.n, form_id: sc(e.fi), field: scFree(e.fl) };
    case "vital": return { lcp_ms: e.vt?.lcp, inp_ms: e.vt?.inp, cls: e.vt?.cls, fcp_ms: e.vt?.fcp, ttfb_ms: e.vt?.ttfb };
    case "error": {
      // The message and where it was thrown, scrubbed: the sample kept, and its hash to count the same error together.
      // A failed request's path has its ids folded, so /api/orders/123 and /api/orders/124 are one failure.
      const scrubbed = free(`${e.err ?? ""}${e.es ? ` (${scrubText(e.es)})` : ""}`);
      const message = (e.ek === "request" ? scrubbed.replace(/^(\S+ )(\S+)/, (_, m: string, p: string) => m + route(p)) : scrubbed).slice(0, 500);
      if (app && e.ek !== "request") {
        // An app's error: its stack kept, and its group by the text and the top frames, not where in a build it was thrown.
        const stack = e.st === undefined ? undefined : free(e.st).slice(0, 4096);
        return { name: "script_error", error_message: message, error_stack: stack, error_hash: appErrorHash(free(e.err ?? "").slice(0, 500), stack, e.es === undefined ? undefined : scrubText(e.es)) };
      }
      return { name: e.ek === "request" ? "request_failed" : "script_error", error_message: message, error_hash: hash64(message) };
    }
    // `heard_from`: the person's own answer, and the assistant it names (ours, whatever the page sent), in props.
    case "custom": return { name: e.n, props: e.n === "heard_from" ? heardFrom(e.pr) : scMap(e.pr), value_micros: micros(e.gv), currency: e.cu?.toUpperCase() };
    case "order": return { order_ref: orderRef(e.rf), value_micros: micros(e.gv), currency: e.cu?.toUpperCase() };
    case "identify": return { anon_distinct_id: e.ai, person_properties: personMap(e.pp) };
    case "set": return { person_properties: personMap(e.pp) };
    case "group": return { group_type: e.gt, group_key: e.gk, group_properties: scMap(e.gp) };
  }
  return {};
}

export async function rows(b: WireBatch, project: ProjectEntry, place: Place, now: number, extra: Extra & { flag?: string } = {}): Promise<Row[]> {
  const at = new Date(now).toISOString();
  const c = b.c ?? {};
  const ua = parseUa(extra.ua ?? "");
  // The user agent (not our app SDK's), the tracker's WebDriver flag and the network, each a reason of its own.
  const bot = extra.ua === undefined && !c.au && !extra.asn ? null : botVerdict({ ua: extra.ua ?? "Mozilla/5.0", webdriver: c.au === 1, asn: extra.asn, app: fromAppSdk(b, extra.ua) });
  const first = b.e.find((e) => e.t === "pageview");
  // The session's source: the context's (every event of the visit), or an old tracker's entering page view.
  const sr = c.sr ?? first?.r ?? "", su = c.su ?? first?.u ?? {};
  const { channel, ai_source } = classify(sr, su, c.ck);
  const consented = c.cs === "granted";
  // An app's batch: the app is the host, the phone's system and model are what the app says (not its user agent's).
  const app = c.ap;
  const appCols: Cols = app ? { platform: app.pl, app_id: app.id, os: app.pl === "ios" ? "iOS" : "Android", os_version: sc(app.osv), device_model: sc(app.dm) } : {};
  const dayHash = extra.ip && extra.daySalt ? await sha64(await extra.daySalt(at.slice(0, 10)), project.projectId, extra.ip, extra.ua ?? "") : undefined;
  const country = place.country && /^[A-Z]{2}$/.test(place.country) ? place.country : undefined;
  const visit: Cols = {
    project_id: project.projectId, received_at: at,
    referrer_host: hostOf(sr) || undefined, utm_source: sc(su.s)?.slice(0, 200), utm_medium: sc(su.m)?.slice(0, 200), utm_campaign: sc(su.c)?.slice(0, 200),
    utm_term: sc(su.tm)?.slice(0, 200), utm_content: sc(su.ct)?.slice(0, 200), click_id_kind: c.ck, channel, ai_source: ai_source || undefined,
    country, region: placeName(place.region), region_code: country && place.regionCode && /^[A-Z0-9]{1,3}$/.test(place.regionCode) ? `${country}-${place.regionCode}` : undefined, city: placeName(place.city), browser: ua.browser, os: ua.os, language: c.lg,
    consented: consented ? 1 : 0, group_keys: consented ? c.g : undefined, tracker_version: c.v, release: c.rl,
    // A bot by its user agent, WebDriver or network keeps its name; a batch our tracker could never have sent is
    // flagged the same way, named for the reason (so it's never counted as a crawler).
    is_bot: bot || extra.flag ? 1 : 0, bot_name: bot?.name ?? (extra.flag ? `Implausible: ${extra.flag}` : undefined),
    // The project's clock and retention, for the ingest's `day` and the row's lifetime.
    tz: projectTz(project), retention_days: projectRetention(project),
    ...appCols,
  };
  // Without consent there is no person: identity events are dropped here (and again at the ingest).
  return b.e.filter((e) => consented || !IDENTITY.has(e.t)).map((e) => {
    const ts = Math.abs(e.ts - now) > DAY ? now : e.ts; // a wrong clock is clamped, never trusted
    return clean({
      ...visit, ts: new Date(ts).toISOString(), type: e.t,
      // Without consent a visitor is the day's hash: the same person's visits that day count once, and nothing longer.
      session_id: hash64(e.sid), seq: e.sq, pageview_id: e.pv ? hash64(e.pv) : undefined, visitor_id: !consented && dayHash ? dayHash : hash64(e.vid),
      distinct_id: consented ? e.di : undefined,
      hostname: app ? app.id : (e.h ?? extra.host)?.toLowerCase(), path: scrubPath(e.p.split("?")[0]!).slice(0, 512) || "/",
      device: app ? (/iPad|Tab/.test(app.dm ?? "") ? "tablet" : "mobile") : e.d ?? deviceOf(extra.ua),
      // The ad click's own id only on the visit's first page view (§7.2), where it landed.
      click_id: e.t === "pageview" && e.sq === 1 ? c.cv : undefined,
      ...eventColumns(e, app),
    });
  });
}

/**
 * Rows for events that each carry their own release (server events, a CDP's calls): one batch per release, so the
 * release is the batch's, as the tag sends it. `releases[i]` is the release of `b.e[i]`; rows follow the groups' order.
 */
export async function rowsPerRelease(b: WireBatch, releases: (string | undefined)[], project: ProjectEntry, place: Place, now: number, extra: Extra = {}): Promise<Row[]> {
  const groups = new Map<string | undefined, WireEvent[]>();
  b.e.forEach((e, i) => { const g = groups.get(releases[i]); if (g) g.push(e); else groups.set(releases[i], [e]); });
  const out: Row[] = [];
  for (const [rl, e] of groups) out.push(...(await rows({ ...b, c: { ...b.c, rl }, e }, project, place, now, extra)));
  return out;
}

/**
 * The page must be one the project counts visits from: its Origin, or its Referer where the Origin was left
 * out, names one of the project's hosts or a subdomain of one ("www." aside, either way). Browsers send an Origin on every
 * POST, so a batch with neither header is no page's and is dropped. `Origin: null` with no Referer can't be checked: a
 * page with `Referrer-Policy: no-referrer` sends it, and so does a sandboxed frame on any page anywhere, so it is dropped
 * unless the project said its pages hide their origin (`nullOrigin`). The Origin is a header: a sender outside a
 * browser sets it to anything, so this keeps other pages' browsers out, not a determined forger.
 */
export function fromSite(origin: string | null, project: Pick<ProjectEntry, "domain" | "hosts" | "nullOrigin"> | string, referer: string | null = null): boolean {
  if (origin === "null" && !referer) return typeof project !== "string" && project.nullOrigin === true;
  const from = origin && origin !== "null" ? origin : referer;
  if (!from) return false;
  let h: string;
  try { h = new URL(from).hostname.toLowerCase().replace(/^www\./, ""); } catch { return false; }
  const hosts = typeof project === "string" ? [project] : project.hosts?.length ? project.hosts : project.domain ? [project.domain] : [];
  return hosts.map(hostOfEntry).some((n) => !!n && (h === n || h.endsWith(`.${n}`)));
}
/** A host as the owner typed it: "https://www.Example.com/shop" and "*.example.com" are both "example.com". */
const hostOfEntry = (x: string) => x.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/:?#].*$/, "").replace(/^\*\./, "").replace(/^www\./, "");

/**
 * Whether this page's batch is a check only: the project's host that names the page most closely (itself or a parent)
 * is still pending. A page whose host can't be read counts as the main domain.
 */
export function pendingHost(host: string | undefined, project: Pick<ProjectEntry, "domain" | "hosts" | "pending">): string | null {
  if (!project.pending?.length) return null;
  const pending = new Set(project.pending.map(hostOfEntry));
  const main = project.domain ? hostOfEntry(project.domain) : "";
  if (!host) return main && pending.has(main) ? main : null;
  const h = hostOfEntry(host);
  const names = [project.domain, ...(project.hosts ?? [])].filter((x): x is string => !!x).map(hostOfEntry).filter((n) => !!n && (h === n || h.endsWith(`.${n}`)));
  const best = names.sort((a, b) => b.length - a.length)[0];
  return best && pending.has(best) ? best : null;
}

/** The page's host, from its Origin or else its Referer: the hostname of events that don't carry their own. */
export const pageHost = (req: Request) => { for (const h of [req.headers.get("origin"), req.headers.get("referer")]) { try { if (h && h !== "null") return new URL(h).hostname; } catch { /* not a URL */ } } return undefined; };

/** The visitor asked not to be tracked: Do Not Track or Global Privacy Control, as the browser sends them. */
export const optedOut = (req: Request) => req.headers.get("dnt") === "1" || req.headers.get("sec-gpc") === "1";

/**
 * What one visitor's events weigh at this project now: 1 while the project is under its plan's events, else `rate`
 * for a kept visitor and 0 for a dropped one. The choice is the visitor's, not the event's, so a kept visitor's every
 * visit, funnel and path stays whole, and the same everywhere and every time (no state: a hash). The hash is keyed by
 * the project's secret salt, so a sender can't choose visitor ids that are always kept; without a salt, the project's id.
 * A rule that isn't a whole rate between 2 and 100 for a month in `YYYY-MM` keeps everything rather than guess.
 */
export async function sampleWeight(project: Pick<ProjectEntry, "projectId" | "salt" | "sample">, vid: string, now: number): Promise<number> {
  const s = project.sample;
  if (!s || !/^\d{4}-\d{2}$/.test(s.month) || !Number.isInteger(s.rate) || s.rate < 2 || s.rate > 100) return 1;
  if (s.month !== new Date(now).toISOString().slice(0, 7)) return 1;
  return BigInt(await sha64(project.salt ?? project.projectId, "sample", vid)) % BigInt(s.rate) === 0n ? s.rate : 0;
}

/** Where a batch goes; `region` is the project's (absent: "eu"). */
export type Sink = (rows: Row[], region?: Region, signal?: AbortSignal) => Promise<void>;

/**
 * Kafka's REST proxy (Redpanda's, or Confluent's): one POST per batch, each row keyed by its project. The proxy's 200
 * is for the request; the broker's word is in the body: Redpanda answers once for each partition it wrote to,
 * Confluent once for each record, and what the broker refused (too large, no leader, a full disk, no such topic) has
 * an error_code and no offset. Any refusal, or a 200 with no offsets to read, fails the whole batch, so the caller
 * retries it and reports a loss (the ingest drops what arrives twice): a batch counts only when the broker took all of
 * it.
 */
export function kafkaRest(url: string, topic: string, auth?: string, f: typeof fetch = fetch): Sink {
  return async (rs, _region, signal) => {
    const r = await f(`${url.replace(/\/$/, "")}/topics/${topic}`, {
      method: "POST",
      headers: { "content-type": "application/vnd.kafka.json.v2+json", ...(auth ? { authorization: auth } : {}) },
      body: JSON.stringify({ records: rs.map((value) => ({ key: value.project_id, value })) }),
      signal,
    });
    if (!r.ok) throw new Error(`Kafka REST answered ${r.status}`);
    let offsets: unknown;
    try { offsets = ((await r.json()) as { offsets?: unknown } | null)?.offsets; } catch { /* no JSON: no offsets */ }
    if (!Array.isArray(offsets) || (!offsets.length && rs.length)) throw new Error("Kafka REST answered 200 without offsets");
    const refused = (offsets as ({ offset?: unknown; error_code?: unknown } | null)[]).find((o) => !o || typeof o.offset !== "number" || o.offset < 0 || (o.error_code != null && o.error_code !== 0));
    if (refused !== undefined) throw new Error(`Kafka refused part of a batch of ${rs.length} records (error ${String(refused?.error_code ?? "unknown")})`);
  };
}

/** Whether a key may send one more batch now: Cloudflare's rate limiter, or the fallback below. */
export type Limit = (key: string) => Promise<boolean>;

/**
 * A per-key fixed window in this isolate's memory: the fallback where the Worker has no rate-limiting binding. Each
 * isolate counts on its own, so it's a loose ceiling; the binding is the real one.
 */
export function memoryLimiter(perWindow: number, windowMs: number, now: () => number = Date.now): Limit {
  const seen = new Map<string, { start: number; n: number }>();
  return async (key) => {
    const t = now(), w = seen.get(key);
    if (!w || t - w.start >= windowMs) { if (seen.size > 10_000) seen.clear(); seen.set(key, { start: t, n: 1 }); return true; }
    w.n++;
    return w.n <= perWindow;
  };
}

/**
 * The project's switches (Settings → Tracking) on a browser's batch, as the tag applies them when a batch leaves: kinds
 * switched off are dropped, sources stripped with `cp: false`, and with Cookie identity (`ck: false`) a batch without
 * consent is dropped whole. The tag's first page view leaves before the config reaches it, and an old script or a forged
 * batch never reads it, so the switches hold here for every batch. Null: drop the batch.
 */
export function enforce(b: WireBatch, eff: Pick<Effective, "ck" | "off">): WireBatch | null {
  if (!eff.ck && b.c?.cs !== "granted") return null;
  const e = b.e.flatMap((x) => trim(x, eff.off) ?? []);
  return e.length ? { ...b, c: b.c && trim(b.c, eff.off, true), e } : null;
}
/** Each key entry's config as the tag takes it, read once per entry (the key list keeps an entry a minute). */
const settings = new WeakMap<ProjectEntry, Effective>();
const settingsOf = (p: ProjectEntry) => { let x = settings.get(p); if (!x) settings.set(p, (x = effective({}, checkConfig(p.config)))); return x; };

/** Tells the API that a pending host's tag was seen: the key and the page's host. Fire and forget. */
export type Verify = (key: string, host: string) => void;
/** Tells the API that traffic was seen and not stored: a development host's batch, a development build's, a not-yet-live project's server events, the wizard's check. */
export type Seen = (key: string, host: string, source: "browser" | "server" | "check" | "app", kinds: string[]) => void;
/** Tells the API that a registered app's first release batch arrived: the key, the platform and the app id. Fire and forget. */
export type VerifyApp = (key: string, pl: "ios" | "android", id: string) => void;

export async function collect(req: Request, d: { lookup: (key: string) => Promise<ProjectEntry | null>; sink: Sink; now?: number; place?: Place; verify?: Verify; verifyApp?: VerifyApp; seen?: Seen; signals?: Signals } & Extra & Buckets): Promise<{ status: number; rows: number }> {
  // Read as a stream and stop past the limit, Content-Length or not.
  const read = await readCapped(req, 65_536);
  if (!read.ok) return { status: read.status, rows: 0 };
  let body: unknown;
  try { body = JSON.parse(read.text); } catch { return { status: 400, rows: 0 }; }
  // The batch against the wire format's schema (every field's type and size) before the key is looked up.
  const checked = checkBatch(body);
  if (!checked.ok) return { status: 400, rows: 0 };
  const b: WireBatch = checked.batch;
  const now = d.now ?? Date.now();
  const net = d.ip ? cutIp(d.ip) : "";
  // The sender's address first, across every key, before the key list is read: one machine can't buy reads.
  const ipKey = await ipKeyOf(d.ip, d.daySalt, now);
  if (ipKey && d.ipLimit && !(await d.ipLimit(`ip:${ipKey}`))) { d.alarm?.("edge: one address over its share", { key: b.k, net }); return { status: 429, rows: 0 }; }
  const project = await d.lookup(b.k);
  // An unknown key or another site's page: the same 204 as a stored batch, and nothing stored, so the answer tells a scraper nothing. Neither is
  // charged to the key's share: junk from elsewhere can't use up a project's real visitors' room.
  // A development host (localhost, a tunnel, a cloud editor) isn't the project's site, so it skips that check: it is noted
  // below, after the same shares, and never stored or used to verify a domain.
  // An app's batch is routed by its app id instead (a registered app of the project, ids compared without case): the
  // page's host plays no part. React Native's fetch sends no Origin and no fetch metadata, and a browser always does on
  // a POST: an app batch with either came from some page, which could otherwise store its visitors as the app's.
  const ap = b.c?.ap;
  const fromBrowser = !!ap && (req.headers.has("origin") || [...req.headers.keys()].some((h) => h.startsWith("sec-fetch-")));
  const app = ap && !fromBrowser ? project?.apps?.find((a) => a.pl === ap.pl && a.id.toLowerCase() === ap.id.toLowerCase()) : undefined;
  const host = pageHost(req);
  const dev = !ap && !!host && isDevHost(host);
  if (!project || (ap ? !app : !dev && !fromSite(req.headers.get("origin"), project, req.headers.get("referer")))) return { status: 204, rows: 0 };
  // The address's slice of this project, then the project's whole share: one machine gets a tenth at most.
  if (ipKey && d.keyIpLimit && !(await d.keyIpLimit(`${b.k}:${ipKey}`))) { d.alarm?.("edge: one address over its share of a project", { project: project.projectId, net }); return { status: 429, rows: 0 }; }
  if (d.limit && !(await d.limit(b.k))) { d.alarm?.("edge: a project over its share", { project: project.projectId }); return { status: 429, rows: 0 }; }
  // An app's development build (or a simulator) is noted with its signals on `<platform>.<app id>`, never stored or
  // verified; the first release batch of an app not yet verified is the proof it's wired, and only that.
  if (app && ap?.dev) {
    const appHost = `${app.pl}.${app.id.toLowerCase()}`;
    d.seen?.(b.k, appHost, "app", [...new Set(b.e.map((e) => e.t))]);
    const list = devSignals(b);
    if (list.length) d.signals?.(b.k, appHost, list, true);
    return { status: 204, rows: 0 };
  }
  if (app && !app.verified) { d.verifyApp?.(b.k, app.pl, app.id); return { status: 204, rows: 0 }; }
  // A verified app's rows carry its id as registered, whatever case the app sent.
  const routed: WireBatch = app ? { ...b, c: { ...b.c, ap: { ...ap!, id: app.id } } } : b;
  // The note carries the page's host, which the sender chooses: a name longer than any real one is dropped.
  if (dev) {
    if (host!.length <= 253) {
      d.seen?.(b.k, host!, "browser", [...new Set(b.e.map((e) => e.t))]);
      const list = devSignals(b);
      if (list.length) d.signals?.(b.k, host!, list);
    }
    return { status: 204, rows: 0 };
  }
  // Not verified, not stored: the first batch from a pending host is the proof of ownership, and only that.
  if (!ap && pendingHost(host, project)) { if (host) d.verify?.(b.k, host); return { status: 204, rows: 0 }; }
  // The project honours Do Not Track and GPC unless it said otherwise: the batch is dropped, the same quiet answer.
  if (project.dnt !== false && optedOut(req)) return { status: 204, rows: 0 };
  // The project's switches hold for every browser batch. An app never reads the config, so its batches mean what they did.
  const sent = ap ? routed : enforce(b, settingsOf(project));
  if (!sent) return { status: 204, rows: 0 };
  // Over the plan's events: only kept visitors' events go on, each row weighted by the rate; the answer
  // stays the same 204, so the page learns nothing about the sample.
  const weight = new Map<string, number>();
  for (const e of sent.e) if (!weight.has(e.vid)) weight.set(e.vid, await sampleWeight(project, e.vid, now));
  // Identity events come only from a consented visitor (§7.18); `rows` would drop them too, this keeps rows and events in step.
  const kept = sent.e.filter((e) => weight.get(e.vid)! > 0 && (b.c?.cs === "granted" || !IDENTITY.has(e.t)));
  if (!kept.length) return { status: 204, rows: 0 };
  // A batch our tracker can't have sent in a browser is kept but flagged, so it never counts toward the plan.
  const flag = implausible(b, req.headers, d.ua ?? "");
  const rs = await rows(kept.length === sent.e.length ? sent : { ...sent, e: kept }, project, d.place ?? {}, now, { ip: d.ip, ua: d.ua, daySalt: d.daySalt, asn: d.asn, flag, host: pageHost(req) });
  // Each kept visitor's rows stand for `rate` visitors (1, the column's default, is left out).
  kept.forEach((e, i) => { const w = weight.get(e.vid)!; if (w > 1) rs[i]!.sample_rate = w; });
  // Handed to delivery, not yet written: the 204 below means accepted for delivery, not stored (see the top of this file).
  await d.sink(rs, project.region === "us" ? "us" : "eu");
  return { status: 204, rows: rs.length };
}
