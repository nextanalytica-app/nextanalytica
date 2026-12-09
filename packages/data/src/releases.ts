/**
 * check_release (spec 2026-11-18 §2, §4, §5): which releases were seen, each one's numbers from raw `events` over the
 * last days, and the judgement of one release against the one first seen before it.
 *
 * An event's release is its own `release`; an event without one takes the label `marker:<ISO time>` of the newest
 * mark_release marker at or before it, and with no marker before it belongs to no release. A visit belongs to the
 * release of its first page view. New error groups are reported at any traffic, new failing requests and new 404/5xx
 * paths once two visits hit them; only comparisons of rates wait for the floors below.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { conversionCondition, type ConversionDef } from "./rollup.ts";
import type { ProjectContext } from "./spec.ts";

/** Page views each release needs before error rates are compared. */
export const ERROR_RATE_FLOOR = 100;
/** Vitals samples a route needs in each release before its load times are compared. */
export const VITALS_FLOOR = 30;
/** Visits each release needs before conversion rates are compared. */
export const CONVERSION_FLOOR = 200;
/** A route is slower when its p75 LCP or INP is worse by this share and by at least SLOWER_MS. */
export const SLOWER_SHARE = 0.2;
export const SLOWER_MS = 200;
/**
 * A rate rose (an error group's share of visits) or fell (a conversion's) when a one-sided two-proportion z-test is
 * below ALPHA divided by the number of groups tested (Bonferroni: 5% for the whole answer, not for each group).
 */
export const ALPHA = 0.05;
/** And an error group's share of visits is at least this many times what it was, in at least RISE_MIN_SESSIONS visits. */
export const RISE_MIN_RATIO = 1.5;
export const RISE_MIN_SESSIONS = 3;
/** A new 404 or 5xx path, or a new failing request, needs this many visits: one visitor's typo or dropped connection isn't a broken link. */
export const NEW_PATH_MIN_SESSIONS = 2;
/** The default release (and the one before it) needs this many visits in the window: one stray or forged event isn't a release. */
export const RELEASE_MIN_SESSIONS = 5;
/** At most this many errors, requests and paths of each kind in an answer. */
export const LIST_MAX = 50;
/** A ceiling on the groups read per release: "new" is decided against all of them, the answer lists LIST_MAX. */
const KEYS_MAX = 10_000;

export type ReleaseSeen = { release: string; firstSeen: string; sessions: number };

export type ReleaseStats = {
  /** Counts weighted by `sample_rate` (what happened); `sessions` and each item's `sessions` are rows (what the tests use). */
  release: string; firstSeen: string; pageViews: number; visits: number; sessions: number;
  errors: { hash: string; text: string; count: number; sessions: number }[];
  requests: { hash: string; text: string; count: number; sessions: number }[];
  statuses: { path: string; status: number; count: number; sessions: number }[];
  vitals: { route: string; samples: number; lcp75: number; inp75: number }[];
  /** Visits by their first page view, and those that converted; rows, not weighted. */
  conversions: { name: string; visits: number; converted: number }[];
};

export type RisingError = { hash: string; text: string; count: number; sessions: number; before_share: number; now_share: number };
export type SlowerRoute = { route: string; metric: "lcp" | "inp"; before_ms: number; now_ms: number; samples: number };
export type ConversionChange = { name: string; before_rate: number; now_rate: number; visits: number; lower: boolean };

export type ReleaseCheck = {
  release: string; against: string | null;
  verdict: "baseline" | "not_enough" | "regressions" | "clean";
  new_errors: ReleaseStats["errors"];
  /** A list, or why rates can't be compared yet. */
  rising_errors: RisingError[] | string;
  new_requests: ReleaseStats["requests"];
  new_statuses: ReleaseStats["statuses"];
  slower_routes: SlowerRoute[] | string;
  conversions: ConversionChange[] | string;
  samples: { page_views: number; visits: number };
  next_step: string;
};

type Markers = { at: string; release: string | null }[];
const markerLabel = (at: string) => `marker:${new Date(at).toISOString()}`;

/** The window's events with their release label (`label`, '' for none), as a WITH clause, and its parameters. */
function labelled(ctx: ProjectContext, o: { markers: Markers; days: number }) {
  const markers = o.markers.map(m => ({ ms: Date.parse(m.at), label: markerLabel(m.at) })).sort((a, b) => a.ms - b.ms);
  const from = new Date(Date.parse(`${ctx.today}T00:00:00Z`) - (o.days + 1) * 86_400_000).toISOString().slice(0, 10);
  const params: Record<string, unknown> = { p: ctx.projectId, from, days: o.days, mt: markers.map(m => m.ms), ml: markers.map(m => m.label) };
  const src = `src AS (
    SELECT ts, type, name, session_id, sample_rate, path, route, status, error_hash, error_message, lcp_ms, inp_ms, form_id,
      arrayLastIndex(t -> t <= toUnixTimestamp64Milli(ts), {mt:Array(Int64)}) AS mi,
      if(release != '', toString(release), if(mi > 0, arrayElement({ml:Array(String)}, mi), '')) AS label
    FROM events
    WHERE project_id = {p:String} AND day >= {from:Date} AND ts >= now64(3) - toIntervalDay({days:UInt16})
      AND is_bot = 0 AND type NOT IN ('identify', 'group', 'set')
  )`;
  return { src, params };
}
const rows = async <T>(ch: ClickHouseClient, query: string, params: Record<string, unknown>) =>
  (await (await ch.query({ query, query_params: params, format: "JSONEachRow" })).json()) as T[];
type N = string | number;

/**
 * The releases seen in the last `days`, each with its visits there, ordered by when each was first seen: over the
 * project's whole history for a release the tag named (a stray event of an old release doesn't make it new), at its
 * time for a marker.
 */
export async function releasesSeen(ch: ClickHouseClient, ctx: ProjectContext, o: { markers: Markers; days: number }): Promise<ReleaseSeen[]> {
  const { src, params } = labelled(ctx, o);
  const inWindow = await rows<{ label: string; sessions: N }>(ch, `WITH ${src} SELECT label, uniqExact(session_id) AS sessions FROM src WHERE label != '' GROUP BY label`, params);
  const named = inWindow.map(x => x.label).filter(l => !l.startsWith("marker:"));
  const first = new Map((named.length ? await rows<{ release: string; first_ms: N }>(ch,
    `SELECT toString(release) AS release, toUnixTimestamp64Milli(min(ts)) AS first_ms FROM events
     WHERE project_id = {p:String} AND release IN {names:Array(String)} AND is_bot = 0 GROUP BY release`, { p: ctx.projectId, names: named }) : [])
    .map(x => [x.release, Number(x.first_ms)]));
  const markerAt = new Map(o.markers.map(m => [markerLabel(m.at), Date.parse(m.at)]));
  return inWindow
    .map(x => ({ release: x.label, ms: (x.label.startsWith("marker:") ? markerAt.get(x.label) : first.get(x.label)) ?? 0, sessions: Number(x.sessions) }))
    .sort((a, b) => a.ms - b.ms || a.release.localeCompare(b.release))
    .map(x => ({ release: x.release, firstSeen: new Date(x.ms).toISOString(), sessions: x.sessions }));
}

/**
 * The release to check and the one before it. Named, it may be any release seen; by default it is the newest with
 * RELEASE_MIN_SESSIONS visits. The one before is the newest with that many visits first seen before it (null: none, a
 * baseline). `skipped` counts the releases with fewer visits left out: newer than the one checked, and earlier ones
 * passed over before the one compared with. Null when there is nothing to check.
 */
export function pickReleases(seen: ReleaseSeen[], release?: string): { cur: ReleaseSeen; prev: ReleaseSeen | null; skipped: { newer: number; earlier: number } } | null {
  const real = (x: ReleaseSeen) => x.sessions >= RELEASE_MIN_SESSIONS;
  const i = release === undefined ? seen.findLastIndex(real) : seen.findIndex(x => x.release === release);
  if (i < 0) return null;
  const j = seen.slice(0, i).findLastIndex(real);
  const few = (list: ReleaseSeen[]) => list.filter(x => !real(x)).length;
  return { cur: seen[i]!, prev: j < 0 ? null : seen[j]!, skipped: { newer: few(seen.slice(i + 1)), earlier: few(seen.slice(j + 1, i)) } };
}

/** The answer's next step, telling what pickReleases skipped: by count, never by name (a name is page data). */
export function noteSkipped(check: ReleaseCheck, skipped: { newer: number; earlier: number }): ReleaseCheck {
  const few = `with fewer than ${RELEASE_MIN_SESSIONS} visits`;
  const notes = [
    check.against !== null && skipped.earlier > 0 && `${plural(skipped.earlier, "earlier release", "earlier releases")} ${few} ${skipped.earlier === 1 ? "was" : "were"} passed over.`,
    skipped.newer > 0 && `${plural(skipped.newer, "newer release", "newer releases")} ${few} ${skipped.newer === 1 ? "isn't" : "aren't"} checked yet; ask again later.`,
  ].filter((x): x is string => !!x);
  const step = check.against === null && skipped.earlier > 0
    ? `No earlier release with ${RELEASE_MIN_SESSIONS} visits to compare with: ${check.next_step[0]!.toLowerCase()}${check.next_step.slice(1)}`
    : check.next_step;
  return notes.length || step !== check.next_step ? { ...check, next_step: [step, ...notes].join(" ") } : check;
}

/** The numbers of the releases asked for (from releasesSeen), in the same order. */
export async function releaseStats(ch: ClickHouseClient, ctx: ProjectContext, o: { markers: Markers; days: number; conversions?: ConversionDef[]; releases: ReleaseSeen[] }): Promise<ReleaseStats[]> {
  if (!o.releases.length) return [];
  const { src, params } = labelled(ctx, o);
  params.labels = o.releases.map(r => r.release);
  const defs = o.conversions ?? [];
  const conds = defs.map((d, i) => conversionCondition(d, i, params));
  const q = <T>(sql: string) => rows<T>(ch, `WITH ${src} ${sql}`, params);
  const mine = "label IN {labels:Array(String)}";
  const listed = (where: string, keys: string, cols: string) =>
    `SELECT label, ${cols}, sum(sample_rate) AS count, uniqExact(session_id) AS sessions FROM src WHERE ${mine} AND ${where}
     GROUP BY label, ${keys} ORDER BY label, count DESC, ${keys} LIMIT ${KEYS_MAX} BY label`;
  const [summary, visits, errors, requests, statuses, vitals] = await Promise.all([
    q<{ label: string; page_views: N; sessions: N }>(`SELECT label, sumIf(sample_rate, type = 'pageview') AS page_views, uniqExact(session_id) AS sessions FROM src WHERE ${mine} GROUP BY label`),
    q<Record<string, N> & { label: string }>(`SELECT vl AS label, sum(w) AS weighted, count() AS visits${conds.map((_, i) => `, countIf(v${i}) AS c${i}`).join("")} FROM (
      SELECT session_id, argMinIf(label, ts, type = 'pageview') AS vl, max(sample_rate) AS w${conds.map((c, i) => `, countIf(${c}) > 0 AS v${i}`).join("")}
      FROM src GROUP BY session_id HAVING countIf(type = 'pageview') > 0
    ) WHERE vl IN {labels:Array(String)} GROUP BY vl`),
    q<{ label: string; hash: string; text: string; count: N; sessions: N }>(listed("type = 'error' AND name != 'request_failed'", "error_hash", "toString(error_hash) AS hash, any(error_message) AS text")),
    // failed requests by group, as the rollup has them (rollup.ts): one sample message each
    q<{ label: string; hash: string; text: string; count: N; sessions: N }>(listed("type = 'error' AND name = 'request_failed'", "error_hash", "toString(error_hash) AS hash, any(error_message) AS text")),
    q<{ label: string; path: string; status: N; count: N; sessions: N }>(listed("type = 'pageview' AND (status = 404 OR status >= 500)", "path, status", "path, status")),
    q<{ label: string; route: string; samples: N; lcp75: N; inp75: N }>(`SELECT label, route, count() AS samples,
      round(ifNotFinite(quantileIf(0.75)(lcp_ms, lcp_ms > 0), 0)) AS lcp75, round(ifNotFinite(quantileIf(0.75)(inp_ms, inp_ms > 0), 0)) AS inp75
      FROM src WHERE ${mine} AND type = 'vital' GROUP BY label, route ORDER BY label, samples DESC, route`),
  ]);
  const by = <T extends { label: string }>(list: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of list) { const g = m.get(r.label); if (g) g.push(r); else m.set(r.label, [r]); }
    return (label: string) => m.get(label) ?? [];
  };
  const [errs, reqs, sts, vts] = [by(errors), by(requests), by(statuses), by(vitals)];
  const sum = new Map(summary.map(s => [s.label, s]));
  const vis = new Map(visits.map(v => [v.label, v]));
  const group = (r: { hash: string; text: string; count: N; sessions: N }) => ({ hash: r.hash, text: r.text, count: Number(r.count), sessions: Number(r.sessions) });
  return o.releases.map(({ release, firstSeen }) => {
    const s = sum.get(release), v = vis.get(release), n = Number(v?.visits ?? 0);
    return {
      release, firstSeen, pageViews: Number(s?.page_views ?? 0), visits: Number(v?.weighted ?? 0), sessions: Number(s?.sessions ?? 0),
      errors: errs(release).map(group),
      requests: reqs(release).map(group),
      statuses: sts(release).map(r => ({ path: r.path, status: Number(r.status), count: Number(r.count), sessions: Number(r.sessions) })),
      vitals: vts(release).map(r => ({ route: r.route, samples: Number(r.samples), lcp75: Number(r.lcp75), inp75: Number(r.inp75) })),
      conversions: defs.map((d, i) => ({ name: d.key, visits: n, converted: Number(v?.[`c${i}`] ?? 0) })),
    };
  });
}

/** When a release that has `have` of `need` since `firstSeen` will have the rest, at its pace so far. */
function askAgain(have: number, need: number, firstSeen: string, now: Date) {
  if (have <= 0) return "ask again once it has had visits";
  const hours = Math.max((now.getTime() - Date.parse(firstSeen)) / 3_600_000, 1 / 60);
  const h = Math.ceil((need - have) / (have / hours));
  return `ask again in about ${h <= 1 ? "an hour" : h < 48 ? `${h} hours` : `${Math.ceil(h / 24)} days`}`;
}

/** The complementary error function (Numerical Recipes' erfcc, fractional error under 1.2e-7). */
function erfc(x: number) {
  const z = Math.abs(x), t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}
/** One-sided p of "the second proportion is higher than the first" (x of n each), by the pooled two-proportion z-test. */
function pHigher(x1: number, n1: number, x2: number, n2: number) {
  const pool = (x1 + x2) / (n1 + n2), se = Math.sqrt(pool * (1 - pool) * (1 / n1 + 1 / n2));
  if (!(se > 0)) return 1;
  return 0.5 * erfc((x2 / n2 - x1 / n1) / se / Math.SQRT2);
}

const round4 = (x: number) => Math.round(x * 10_000) / 10_000;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** This release against the one before it (null: nothing before it, a baseline). */
export function judgeRelease(cur: ReleaseStats, prev: ReleaseStats | null, now = new Date()): ReleaseCheck {
  const samples = { page_views: cur.pageViews, visits: cur.visits };
  if (!prev) return {
    release: cur.release, against: null, verdict: "baseline", new_errors: [], rising_errors: [], new_requests: [], new_statuses: [],
    slower_routes: [], conversions: [], samples,
    next_step: `Baseline recorded: ${cur.pageViews} page views of this release (see \`release\`); deploy the next one and ask again.`,
  };
  const top = <T extends { count: number }>(list: T[]) => [...list].sort((a, b) => b.count - a.count).slice(0, LIST_MAX);

  // new problems, against every group of the release before: errors at any traffic, requests and paths in two visits
  const before = { errors: new Set(prev.errors.map(e => e.hash)), requests: new Set(prev.requests.map(r => r.hash)), statuses: new Set(prev.statuses.map(s => `${s.status} ${s.path}`)) };
  const new_errors = top(cur.errors.filter(e => !before.errors.has(e.hash)));
  const new_requests = top(cur.requests.filter(r => r.sessions >= NEW_PATH_MIN_SESSIONS && !before.requests.has(r.hash)));
  const new_statuses = top(cur.statuses.filter(s => s.sessions >= NEW_PATH_MIN_SESSIONS && !before.statuses.has(`${s.status} ${s.path}`)));

  // error groups: the share of visits that had them
  let rising_errors: RisingError[] | string;
  if (cur.pageViews < ERROR_RATE_FLOOR) rising_errors = `Not enough visits yet: ${cur.pageViews} of ${ERROR_RATE_FLOOR} page views; ${askAgain(cur.pageViews, ERROR_RATE_FLOOR, cur.firstSeen, now)}.`;
  else if (prev.pageViews < ERROR_RATE_FLOOR) rising_errors = `The release before had ${prev.pageViews} page views, too few to compare error rates.`;
  else {
    const old = new Map(prev.errors.map(e => [e.hash, e.sessions]));
    const tested = cur.errors.filter(e => old.has(e.hash));
    rising_errors = top(tested.flatMap(e => {
      const was = old.get(e.hash)!, p0 = was / prev.sessions, p1 = e.sessions / cur.sessions;
      const rose = e.sessions >= RISE_MIN_SESSIONS && p1 >= p0 * RISE_MIN_RATIO && pHigher(was, prev.sessions, e.sessions, cur.sessions) < ALPHA / tested.length;
      return rose ? [{ hash: e.hash, text: e.text, count: e.count, sessions: e.sessions, before_share: round4(p0), now_share: round4(p1) }] : [];
    }));
  }

  // load times: routes with enough samples on both sides
  let slower_routes: SlowerRoute[] | string;
  const prevRoutes = new Map(prev.vitals.filter(v => v.samples >= VITALS_FLOOR).map(v => [v.route, v]));
  const compared = cur.vitals.filter(v => v.samples >= VITALS_FLOOR && prevRoutes.has(v.route));
  if (!prevRoutes.size) slower_routes = `The release before had no route with ${VITALS_FLOOR} load-time samples, too few to compare.`;
  else if (!compared.length) {
    const have = Math.max(0, ...cur.vitals.filter(v => prevRoutes.has(v.route)).map(v => v.samples));
    slower_routes = `Not enough visits yet: no route has ${VITALS_FLOOR} load-time samples in both releases; ${askAgain(have, VITALS_FLOOR, cur.firstSeen, now)}.`;
  } else slower_routes = compared.flatMap(v => {
    const p = prevRoutes.get(v.route)!;
    return (["lcp", "inp"] as const).flatMap(metric => {
      const was = p[`${metric}75`], is = v[`${metric}75`];
      return was > 0 && is > 0 && is >= was * (1 + SLOWER_SHARE) && is - was >= SLOWER_MS ? [{ route: v.route, metric, before_ms: was, now_ms: is, samples: v.samples }] : [];
    });
  }).slice(0, LIST_MAX);

  // conversions: the share of visits (by their first page view) that converted
  let conversions: ConversionChange[] | string;
  const visitsNow = cur.conversions[0]?.visits ?? 0, visitsBefore = prev.conversions[0]?.visits ?? 0;
  if (!cur.conversions.length) conversions = [];
  else if (visitsNow < CONVERSION_FLOOR) conversions = `Not enough visits yet: ${visitsNow} of ${CONVERSION_FLOOR} visits; ${askAgain(visitsNow, CONVERSION_FLOOR, cur.firstSeen, now)}.`;
  else if (visitsBefore < CONVERSION_FLOOR) conversions = `The release before had ${visitsBefore} visits, too few to compare conversions.`;
  else conversions = cur.conversions.map(c => {
    const was = prev.conversions.find(x => x.name === c.name)?.converted ?? 0;
    return { name: c.name, before_rate: round4(was / visitsBefore), now_rate: round4(c.converted / visitsNow), visits: visitsNow,
      lower: pHigher(c.converted, visitsNow, was, visitsBefore) < ALPHA / cur.conversions.length };
  });

  const found = [
    new_errors.length && plural(new_errors.length, "new error", "new errors"),
    new_requests.length && plural(new_requests.length, "new failing request", "new failing requests"),
    new_statuses.length && plural(new_statuses.length, "new 404 or 5xx path", "new 404 or 5xx paths"),
    Array.isArray(rising_errors) && rising_errors.length && plural(rising_errors.length, "more frequent error", "more frequent errors"),
    Array.isArray(slower_routes) && slower_routes.length && plural(new Set(slower_routes.map(r => r.route)).size, "slower route", "slower routes"),
    Array.isArray(conversions) && conversions.some(c => c.lower) && plural(conversions.filter(c => c.lower).length, "lower conversion rate", "lower conversion rates"),
  ].filter((x): x is string => !!x);
  const notCompared = [typeof slower_routes === "string" && "load times", typeof conversions === "string" && "conversion rates"].filter((x): x is string => !!x);
  const verdict = found.length ? "regressions" : cur.pageViews < ERROR_RATE_FLOOR ? "not_enough" : "clean";
  const next_step =
    verdict === "regressions" ? `Fix what's listed (${found.join(", ")}), then deploy and call check_release again.`
    : verdict === "not_enough" ? `No new errors, failing requests or 404/5xx paths in ${cur.pageViews} page views, but not enough visits yet to compare rates: ${askAgain(cur.pageViews, ERROR_RATE_FLOOR, cur.firstSeen, now)}.`
    : typeof rising_errors === "string" ? `No new problems in ${cur.pageViews} page views; the release before had too few page views to compare error rates.`
    : `No regressions in ${cur.pageViews} page views${notCompared.length ? `; ${notCompared.join(" and ")} couldn't be compared: too few visits` : ""}.`;
  return { release: cur.release, against: prev.release, verdict, new_errors, rising_errors, new_requests, new_statuses, slower_routes, conversions, samples, next_step };
}
