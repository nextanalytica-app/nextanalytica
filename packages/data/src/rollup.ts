/**
 * The Rollup job (DATA-ARCHITECTURE §7.4): rebuilds one project's day of every `r_*` table from `events`. It runs for
 * today and yesterday every 10 minutes when their event count moved, for a day an erasure took events from, and for every kept day when
 * the project's time zone or conversion definitions change. A rebuild writes the day under a new build, switches readers
 * to it with one row in `r_builds`, then deletes the older builds: a reader never sees the day partial or empty, and a
 * row whose dimensions changed never lingers.
 *
 * Counts are weighted by `sample_rate` (a row kept 1 in N stands for N). A conversion counts once per visit: a visit
 * that sends the thank-you page twice is one conversion. A visit that crosses midnight counts on both days, like the
 * `sessions` table.
 */
import type { ClickHouseClient } from "@clickhouse/client";

/** A project's conversion definition (Postgres `conversion_def`, §7.6). */
export interface ConversionDef {
  key: string;
  rule: { event?: string; form?: string; step?: string; path?: string; order?: boolean; click?: string };
  value?: { from: "event" } | { fixed: { amount_micros: number; currency: string } };
  /** When it was first set (ISO): a click conversion counts from then, as the tag sent nothing for it before. */
  since?: string;
}

/**
 * The event the tag sends for a click conversion: a prefix plus the key. `conversion:` was the wish, but the tag's
 * goal names (GOAL_NAME, checked in the browser and on the edge) take only a-z, 0-9 and _, so the prefix is
 * `conversion_`, and a click conversion's key is one that fits after it (CLICK_KEY).
 */
export const clickEvent = (key: string) => `conversion_${key}`;
/** A click conversion's key: what GOAL_NAME takes after the prefix (40 characters in all). */
export const CLICK_KEY = /^[a-z0-9_]{1,29}$/;

/** The tag's config goals (`g`) for a project's click conversions: `{ n, s, v?, c? }`, a fixed value in its units. */
export function tagGoals(defs: Pick<ConversionDef, "key" | "rule" | "value">[]) {
  return defs.filter(d => d.rule.click).map(d => {
    const fixed = d.value && "fixed" in d.value ? d.value.fixed : undefined;
    return { n: clickEvent(d.key), s: d.rule.click!, ...(fixed ? { v: fixed.amount_micros / 1e6, c: fixed.currency.toUpperCase() } : {}) };
  });
}

export const ROLLUP_TABLES = ["r_pages_daily", "r_acquisition_daily", "r_conversions_daily", "r_forms_daily", "r_vitals_daily", "r_errors_daily", "r_crawls_daily", "r_events_daily"] as const;

const KEY = /^[a-z0-9_-]{1,40}$/;

/** The condition an event must meet to be the conversion; values are bound as parameters. */
export function conversionCondition(def: ConversionDef, i: number, params: Record<string, unknown>): string {
  const r = def.rule, parts: string[] = [];
  if (r.event) { params[`ce${i}`] = r.event; parts.push(`(type IN ('custom', 'click') AND name = {ce${i}:String})`); }
  if (r.form) {
    params[`cf${i}`] = r.form;
    parts.push(`(type = 'form' AND form_id = {cf${i}:String} AND name = ${r.step === "start" ? "'start'" : "'submit'"})`);
  }
  if (r.path) {
    const prefix = r.path.endsWith("*");
    params[`cp${i}`] = prefix ? r.path.slice(0, -1) : r.path;
    parts.push(`(type = 'pageview' AND ${prefix ? `startsWith(path, {cp${i}:String})` : `path = {cp${i}:String}`})`);
  }
  if (r.order) parts.push("(type = 'order')");
  if (r.click) {
    // the tag's own event (conversion_<key>, never the site's <key>), and only from when the conversion was set
    params[`cc${i}`] = clickEvent(def.key);
    if (def.since) params[`cs${i}`] = def.since;
    parts.push(`(type = 'custom' AND name = {cc${i}:String}${def.since ? ` AND ts >= parseDateTime64BestEffort({cs${i}:String}, 3, 'UTC')` : ""})`);
  }
  if (!parts.length) throw new Error(`conversion "${def.key}" has no rule`);
  return parts.join(" OR ");
}

/** A visit's value of a conversion (an aggregate over its events): the fixed value once, or the events' own. */
export function valueExpr(def: ConversionDef, cond: string, i: number, params: Record<string, unknown>): string {
  if (def.value && "fixed" in def.value) { params[`cv${i}`] = def.value.fixed.amount_micros; return `if(countIf(${cond}) > 0, {cv${i}:Int64}, 0)`; }
  return `sumIf(value_micros, ${cond})`;
}

/** The filter every read of a rollup table carries: only each day's newest marked build, never one still being written. */
export const liveBuild = (p = "project") => `(day, build) IN (SELECT day, max(build) FROM r_builds WHERE project_id = {${p}:String} GROUP BY day)`;

/** The statements that rebuild one project's day, with their parameters. */
export function rollupStatements(projectId: string, day: string, conversions: ConversionDef[], build = 0) {
  const params: Record<string, unknown> = { project: projectId, day, build };
  const defs = conversions.filter(d => KEY.test(d.key));
  const conds = defs.map((d, i) => conversionCondition(d, i, params));
  defs.forEach((d, i) => { params[`ck${i}`] = d.key; });

  const base = "project_id = {project:String} AND day = {day:Date} AND is_bot = 0 AND type NOT IN ('identify', 'group', 'set')";
  const convMap = defs.length ? `map(${defs.map((_, i) => `{ck${i}:String}, toUInt64(countIf(${conds[i]}) > 0)`).join(", ")})` : "CAST(map(), 'Map(String, UInt64)')"; // a project with no conversions yet: an empty map of the right type
  const valMap = defs.length ? `map(${defs.map((d, i) => `{ck${i}:String}, toInt64(${valueExpr(d, conds[i], i, params)})`).join(", ")})` : "CAST(map(), 'Map(String, Int64)')";
  // One row per visit of the day: where it came from, where it entered and left, what it converted.
  const visitsOf = (where: string) => `visits AS (
  SELECT session_id, max(sample_rate) AS w, any(retention_days) AS keep,
    argMinIf(hostname, ts, type = 'pageview') AS e_host, argMinIf(route, ts, type = 'pageview') AS e_route, argMinIf(path, ts, type = 'pageview') AS e_path,
    argMaxIf(hostname, ts, type = 'pageview') AS x_host, argMaxIf(route, ts, type = 'pageview') AS x_route, argMaxIf(path, ts, type = 'pageview') AS x_path,
    countIf(type = 'pageview') AS pv, sumIf(engaged_ms, type = 'leave') AS eng,
    max(channel) AS channel, max(ai_source) AS ai_source, max(referrer_host) AS referrer_host,
    max(utm_source) AS utm_source, max(utm_medium) AS utm_medium, max(utm_campaign) AS utm_campaign, max(utm_term) AS utm_term,
    max(click_id_kind) AS click_id_kind, max(device) AS device, max(country) AS country,
    anyIf(currency, type = 'order') AS order_currency,
    ${convMap} AS conv, ${valMap} AS conv_value
  FROM events WHERE ${where}
  GROUP BY session_id
)`;
  const visits = visitsOf(base);
  // server events (E4.1): no visit of their own; their conversions count under the channel "Server", in events too
  const server = "project_id = {project:String} AND day = {day:Date} AND is_bot = 1 AND bot_name = 'Server'";

  const ins: string[] = [];

  // pages: views and visits per page, entries and bounces at the entry page, exits at the exit page, scroll on leave
  ins.push(`INSERT INTO r_pages_daily (project_id, day, hostname, route, path, device, channel, country, pageviews, visits, entries, exits, bounces, scroll_sum, scroll_n, engaged_ms, built_at, retention_days, build)
WITH ${visits}
SELECT {project:String} AS project_id, {day:Date} AS day, hostname, route, path, device, channel, country,
  sum(pageviews), sum(visits), sum(entries), sum(exits), sum(bounces), sum(scroll_sum), sum(scroll_n), sum(engaged_ms), now(), max(keep), {build:UInt64}
FROM (
  SELECT hostname, route, path, device, channel, country, sumIf(sample_rate, type = 'pageview') AS pageviews,
    uniqExactIf(session_id, type = 'pageview') AS visits, 0 AS entries, 0 AS exits, 0 AS bounces,
    sumIf(scroll_pct * sample_rate, type = 'leave') AS scroll_sum, sumIf(sample_rate, type = 'leave') AS scroll_n,
    sumIf(engaged_ms * sample_rate, type = 'leave') AS engaged_ms, max(retention_days) AS keep
  FROM events WHERE ${base} GROUP BY hostname, route, path, device, channel, country
  UNION ALL
  SELECT e_host, e_route, e_path, device, channel, country, 0, 0, sum(w), 0, sumIf(w, pv = 1), 0, 0, 0, max(keep)
  FROM visits WHERE pv > 0 GROUP BY e_host, e_route, e_path, device, channel, country
  UNION ALL
  SELECT x_host, x_route, x_path, device, channel, country, 0, 0, 0, sum(w), 0, 0, 0, 0, max(keep)
  FROM visits WHERE pv > 0 GROUP BY x_host, x_route, x_path, device, channel, country
)
GROUP BY hostname, route, path, device, channel, country`);

  ins.push(`INSERT INTO r_acquisition_daily (project_id, day, channel, ai_source, referrer_host, utm_source, utm_medium, utm_campaign, utm_term, landing_route, device, country, visits, bounces, pageviews, engaged_ms, conversions, conversion_value_micros, built_at, retention_days, build)
WITH ${visits}
SELECT {project:String}, {day:Date}, channel, ai_source, referrer_host, utm_source, utm_medium, utm_campaign, utm_term, e_route, device, country,
  sum(w), sumIf(w, pv = 1), sum(pv * w), sum(eng * w),
  sumMap(mapApply((k, v) -> (k, v * w), conv)), sumMap(mapApply((k, v) -> (k, v * toInt64(w)), conv_value)), now(), max(keep), {build:UInt64}
FROM visits
GROUP BY channel, ai_source, referrer_host, utm_source, utm_medium, utm_campaign, utm_term, e_route, device, country`);

  if (defs.length) ins.push(`INSERT INTO r_conversions_daily (project_id, day, conversion, channel, ai_source, referrer_host, utm_source, utm_medium, utm_campaign, utm_term, click_id_kind, landing_route, device, country, currency, conversions, value_micros, built_at, retention_days, build)
WITH ${visits}
SELECT {project:String}, {day:Date}, k, channel, ai_source, referrer_host, utm_source, utm_medium, utm_campaign, utm_term, click_id_kind, e_route, device, country, order_currency,
  sum(w), sum(conv_value[k] * toInt64(w)), now(), max(keep), {build:UInt64}
FROM visits ARRAY JOIN mapKeys(conv) AS k
WHERE conv[k] > 0
GROUP BY k, channel, ai_source, referrer_host, utm_source, utm_medium, utm_campaign, utm_term, click_id_kind, e_route, device, country, order_currency`);
  if (defs.length) ins.push(`INSERT INTO r_conversions_daily (project_id, day, conversion, channel, ai_source, referrer_host, utm_source, utm_medium, utm_campaign, utm_term, click_id_kind, landing_route, device, country, currency, conversions, value_micros, built_at, retention_days, build)
WITH ${visitsOf(server)}
SELECT {project:String}, {day:Date}, k, channel, ai_source, referrer_host, utm_source, utm_medium, utm_campaign, utm_term, click_id_kind, e_route, device, country, order_currency,
  sum(w), sum(conv_value[k] * toInt64(w)), now(), max(keep), {build:UInt64}
FROM visits ARRAY JOIN mapKeys(conv) AS k
WHERE conv[k] > 0
GROUP BY k, channel, ai_source, referrer_host, utm_source, utm_medium, utm_campaign, utm_term, click_id_kind, e_route, device, country, order_currency`);

  // forms: per visit and form, where it stopped when it was started and never sent
  ins.push(`INSERT INTO r_forms_daily (project_id, day, form_id, field, route, device, starts, reached, abandoned, submits, built_at, retention_days, build)
SELECT {project:String}, {day:Date}, form_id, field, route, device, sum(starts), sum(reached), sum(abandoned), sum(submits), now(), max(keep), {build:UInt64}
FROM (
  SELECT session_id, form_id, '' AS field, any(route) AS route, any(device) AS device,
    max(sample_rate) * toUInt64(countIf(name = 'start') > 0) AS starts, 0 AS reached, 0 AS abandoned,
    max(sample_rate) * toUInt64(countIf(name = 'submit') > 0) AS submits, max(retention_days) AS keep
  FROM events WHERE ${base} AND type = 'form' GROUP BY session_id, form_id
  UNION ALL
  SELECT session_id, form_id, field, any(route), any(device), 0, max(sample_rate), 0, 0, max(retention_days)
  FROM events WHERE ${base} AND type = 'form' AND name = 'field' GROUP BY session_id, form_id, field
  UNION ALL
  SELECT session_id, form_id, argMaxIf(field, ts, name = 'field') AS last_field, any(route), any(device), 0, 0, max(sample_rate), 0, max(retention_days)
  FROM events WHERE ${base} AND type = 'form' GROUP BY session_id, form_id
  HAVING countIf(name = 'start') > 0 AND countIf(name = 'submit') = 0 AND last_field != ''
)
GROUP BY form_id, field, route, device`);

  ins.push(`INSERT INTO r_vitals_daily (project_id, day, route, device, samples, lcp, inp, cls, fcp, ttfb, built_at, retention_days, build)
SELECT {project:String}, {day:Date}, route, device, count(),
  quantilesTDigestStateIf(0.5, 0.75, 0.9, 0.95, 0.99)(lcp_ms, lcp_ms > 0), quantilesTDigestStateIf(0.5, 0.75, 0.9, 0.95, 0.99)(inp_ms, inp_ms > 0),
  quantilesTDigestStateIf(0.5, 0.75, 0.9, 0.95, 0.99)(cls, cls >= 0), quantilesTDigestStateIf(0.5, 0.75, 0.9, 0.95, 0.99)(fcp_ms, fcp_ms > 0),
  quantilesTDigestStateIf(0.5, 0.75, 0.9, 0.95, 0.99)(ttfb_ms, ttfb_ms > 0), now(), max(retention_days), {build:UInt64}
FROM events WHERE ${base} AND type = 'vital'
GROUP BY route, device`);

  ins.push(`INSERT INTO r_errors_daily (project_id, day, route, kind, error_hash, sample, referrer_route, count, visits, built_at, retention_days, build)
SELECT {project:String}, {day:Date}, route, kind, h, any(sample), '' AS referrer_route, sum(sample_rate), uniqExact(session_id), now(), max(retention_days), {build:UInt64}
FROM (
  SELECT route, if(name = 'request_failed', 'request_failed', 'script_error') AS kind, error_hash AS h, error_message AS sample, sample_rate, session_id, retention_days FROM events WHERE ${base} AND type = 'error'
  UNION ALL
  SELECT route, 'not_found', 0, '', sample_rate, session_id, retention_days FROM events WHERE ${base} AND type = 'pageview' AND status = 404
)
GROUP BY route, kind, h`);

  // AI crawler hits (is_bot = 1, so no visit rollup above sees them): hits per bot, route and response class
  ins.push(`INSERT INTO r_crawls_daily (project_id, day, bot_name, bot_owner, bot_purpose, bot_verified, bot_sender, ai_source, route, status_class, hits, built_at, retention_days, build)
SELECT {project:String}, {day:Date}, bot_name, bot_owner, bot_purpose, bot_verified, bot_sender, ai_source, route,
  multiIf(status BETWEEN 200 AND 299, '2xx', status BETWEEN 300 AND 399, '3xx', status BETWEEN 400 AND 499, '4xx', status BETWEEN 500 AND 599, '5xx', 'unknown') AS status_class,
  count(), now(), max(retention_days), {build:UInt64}
FROM events WHERE project_id = {project:String} AND day = {day:Date} AND type = 'crawl'
GROUP BY bot_name, bot_owner, bot_purpose, bot_verified, bot_sender, ai_source, route, status_class`);

  ins.push(`INSERT INTO r_events_daily (project_id, day, type, name, route, device, count, prop_keys, built_at, retention_days, build)
SELECT {project:String}, {day:Date}, type, name, route, device, sum(sample_rate), arraySlice(groupUniqArrayArray(50)(mapKeys(props)), 1, 50), now(), max(retention_days), {build:UInt64}
FROM events WHERE (${base}) OR (${server})
GROUP BY type, name, route, device`);

  const older = ROLLUP_TABLES.map(t => `DELETE FROM ${t} WHERE project_id = {project:String} AND day = {day:Date} AND build < {build:UInt64}`);
  const cleanup = ROLLUP_TABLES.map(t => `DELETE FROM ${t} WHERE project_id = {project:String} AND day = {day:Date} AND build = {build:UInt64}`);
  const mark = `INSERT INTO r_builds (project_id, day, build, retention_days)
SELECT {project:String}, {day:Date}, {build:UInt64}, max(retention_days) FROM events WHERE project_id = {project:String} AND day = {day:Date}`;
  return { params, statements: [...ins, mark, ...older], cleanup };
}

/** A new build id: later than the day's live one whatever the clock says, and apart from another build's of the same moment. */
export const newBuild = (live: number, now = Date.now(), rand = Math.random) => Math.max(now * 1000, live + 1) + Math.floor(rand() * 1000);

/** Rebuild one project's day: its rows under a new build, then the marker that makes it the day's, then older builds deleted. */
export async function rebuildDay(ch: ClickHouseClient, projectId: string, day: string, conversions: ConversionDef[]) {
  const live = Number((await (await ch.query({ query: "SELECT max(build) AS b FROM r_builds WHERE project_id = {p:String} AND day = {d:Date}", query_params: { p: projectId, d: day }, format: "JSONEachRow" })).json<{ b: string }>())[0]?.b ?? 0);
  const build = newBuild(live);
  const { params, statements, cleanup } = rollupStatements(projectId, day, conversions, build);
  const settings = { mutations_sync: "2", lightweight_deletes_sync: "2", max_bytes_before_external_group_by: "268435456" } as const;
  const run = (query: string) => ch.command({ query, query_params: Object.fromEntries(Object.entries(params).filter(([k]) => query.includes(`{${k}:`))), clickhouse_settings: settings });
  let marked = false;
  try {
    for (const query of statements) {
      // from the marker on, clean up nothing: an error there doesn't say whether the server still commits it (the client
      // leaving doesn't cancel an INSERT … SELECT), and rows of a build no marker names are read by no one and deleted by the next build
      if (query.startsWith("INSERT INTO r_builds")) marked = true;
      await run(query);
    }
  } catch (e) {
    // before the marker the build is no reader's: take its rows back
    if (!marked) for (const query of cleanup) await run(query).catch(() => {});
    throw e;
  }
  return { build };
}
