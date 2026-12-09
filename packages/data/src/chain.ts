/**
 * The AI chain (spec 2026-11-20-ai-crawler-chain §5): every visit of the `AI assistants` channel that started in the
 * period gets one level, the first that fits, so the three add up to the channel:
 *
 * - `fetched_page`: the same assistant (`ai_source`) fetched the visit's entry route live (`bot_purpose = 'user_fetch'`)
 *   in the `CHAIN_WINDOW_MS` before the visit started;
 * - `fetched_site`: the same, on any route;
 * - `ai_referred`: no such fetch.
 *
 * Only `verified` and `unknown` fetches count; an `unverified` one (a borrowed name) never does. Each level has its
 * visits, conversions (each conversion key a visit met, once, as `r_conversions_daily` counts them) and revenue in the
 * project's currency: the visit's `order` events, plus Stripe payments tied by `distinct_id` to the person's latest visit
 * that started before the payment, less one payment for each of the person's `order` events in the period (a purchase
 * sent both ways counts once, `STRIPE`). Paid money that can't be tied to a visit (Stripe payments without `distinct_id`, Odoo) is `revenue_left_out`.
 * Refunds don't reduce it, as in the `revenue` metric. Visits, conversions and orders are weighted by `sample_rate`,
 * like the rollups.
 *
 * `self_reported` (spec §6) stands apart and is never added to the levels: the people with a `heard_from` answer in the
 * period whose `props.heard_ai` names an assistant (any of their answers: "a friend", then "ChatGPT" counts), whatever
 * channel they came from. A person is the `person_id` (merged, as `actorEvents` reads it) of any event of the visit, else
 * its `distinct_id`, else the visit itself, so an answer given before consent counts once, in its visit. Their
 * conversions and revenue are their visits' in the period (the site's server events are their own visits), plus their
 * Stripe payments by `distinct_id`, less one for each of their `order` events in the period, as above. `also_in_levels`: those of
 * them with an AI assistants visit in the period, so the overlap is visible. Erased people are left out. Weighted by
 * `sample_rate` like the levels.
 *
 * Joined at query time on raw rows (`events` crawl rows × `sessions`), bounded by the project and the period's days
 * (the day before too, for a window that crosses midnight) and, for crawl rows, `session_id = 0` (the edge writes every
 * crawl row with it, apps/edge/src/crawls.ts), so each read stays inside the sorting key; nothing joined is stored. The
 * latest fetch at or before each visit is found with an ASOF join, so the join stays one row per visit however many
 * fetches there are. Each query stops after `CHAIN_SECONDS`, under the readers' own ceilings (packages/db
 * `READER_PROFILES`: 30 seconds for agents, 10 for screens), so a slow chain can't hold the dashboard up.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { PAID, withFx } from "./compile.ts";
import { actorEvents, ERASED, SERVER, ZERO } from "./people.ts";
import { conversionCondition, type ConversionDef } from "./rollup.ts";
import { checkPeriod, type ProjectContext, type SpecInput } from "./spec.ts";

/** How long before a visit an assistant's fetch still counts toward it. */
export const CHAIN_WINDOW_MS = 30 * 60_000;
/** Each chain query's own time limit (`max_execution_time`), in seconds. */
export const CHAIN_SECONDS = 10;
export type ChainLevel = "fetched_page" | "fetched_site" | "ai_referred";
export type ChainRow = { level: ChainLevel; sessions: number; conversions: number; revenue: number };
/** People who said an assistant sent them, apart from the levels; `also_in_levels`, those with an AI assistants visit too. */
export type SelfReported = { people: number; conversions: number; revenue: number; also_in_levels: number };
export type AiChain = {
  levels: ChainRow[];
  /** Per route: the live fetches of it in the period, and the `fetched_page` visits that entered on it. */
  routes: { route: string; user_fetches: number; matched_sessions: number }[];
  /** Median seconds from the fetch to the visit, `fetched_page` only; null without any. */
  median_lag_seconds: number | null;
  revenue_left_out: number;
  self_reported: SelfReported;
  currency: string;
  note: string;
  /** Only when some amounts had no exchange rate for their day: how many, left out of the money. */
  money_note?: string;
};

export const CHAIN_LEVELS: ChainLevel[] = ["fetched_page", "fetched_site", "ai_referred"];
export const CHAIN_NOTE = "Levels show visits that followed an assistant's fetch in time, not proof the answer caused the visit. Most fetches lead to no visit.";
/** Routes in the answer: the most matched visits first, then the most fetched. */
const ROUTES = 20;

/** A live fetch that counts: an assistant fetching for a person, not shown to be borrowing the name. */
const FETCH = "session_id = 0 AND type = 'crawl' AND bot_purpose = 'user_fetch' AND bot_verified IN ('verified', 'unknown')";
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);

/** The CTEs every chain query shares: `ai` (the period's AI visits), `fetches` and `lv` (each AI visit's level). */
const LEVELS = `
  -- every visit that touched the days read, merged across its days; first_day is the day it started
  ai AS (
    SELECT * FROM (
      SELECT session_id, min(started_at) AS started_at, min(day) AS first_day, max(channel) AS channel, toString(max(ai_source)) AS ai_source,
        toString(argMinMerge(entry_route)) AS entry_route, max(weight) AS w
      FROM sessions WHERE project_id = {p:String} AND day BETWEEN {before:Date} AND {to:Date} GROUP BY session_id
    ) WHERE channel = 'AI assistants' AND first_day >= {from:Date}
  ),
  fetches AS (
    SELECT toString(ai_source) AS ai_source, toString(route) AS route, ts FROM events
    WHERE project_id = {p:String} AND day BETWEEN {before:Date} AND {to:Date} AND ${FETCH} AND ai_source != ''
  ),
  -- the latest fetch at or before the visit, of its entry route (pg) and of any route (st); none reads as 1970
  lv AS (
    SELECT ai.session_id AS session_id, ai.w AS w, ai.entry_route AS entry_route, toUnixTimestamp64Milli(ai.started_at) AS start_ms,
      multiIf(toUnixTimestamp64Milli(pg.ts) >= start_ms - {win:Int64}, 'fetched_page', toUnixTimestamp64Milli(st.ts) >= start_ms - {win:Int64}, 'fetched_site', 'ai_referred') AS level,
      (start_ms - toUnixTimestamp64Milli(pg.ts)) / 1000 AS page_lag
    FROM ai
    ASOF LEFT JOIN fetches AS pg ON pg.ai_source = ai.ai_source AND pg.route = ai.entry_route AND ai.started_at >= pg.ts
    ASOF LEFT JOIN fetches AS st ON st.ai_source = ai.ai_source AND ai.started_at >= st.ts
  )`;

/**
 * The period's paid Stripe payments tied to a person (`distinct_id`) that aren't the copy of one of their `order`
 * events (`orders`: a query of their `event_id`, `distinct_id`, `ts`, `currency` and `value_micros`, a day wider than
 * the period at each edge), so a purchase sent both ways counts once, as its order. No reference is on both sides
 * (the charge's metadata has no order reference, and the tag scrubs an id like the charge's out of `ref`), so an order
 * removes the person's payment nearest to it in time, within an hour, preferring the same amount and currency (an
 * order's empty currency is the project's). The cost: a payment within the hour of an order paid another way is taken
 * for its copy. Payments are read a day wider too, so a charge before midnight pairs with its order after it; only the
 * period's go.
 */
const STRIPE = (orders: string) => {
  const pay = `SELECT ref_id, distinct_id, at, day, toString(currency) AS currency, amount_micros FROM src_revenue FINAL
    WHERE project_id = {p:String} AND day BETWEEN {before:Date} AND {after:Date} AND source = 'stripe' AND kind = 'payment' AND ${PAID} AND distinct_id != ''`;
  return `
  SELECT distinct_id, at, day, currency, amount_micros FROM (${pay}) WHERE day BETWEEN {from:Date} AND {to:Date} AND ref_id NOT IN (
    SELECT argMin(p.ref_id, (toUInt8(p.amount_micros != o.value_micros OR p.currency != if(o.currency = '', {pcur:String}, o.currency)), abs(dateDiff('second', p.at, o.ts))))
    FROM (${orders}) AS o INNER JOIN (${pay}) AS p ON p.distinct_id = o.distinct_id
    WHERE abs(dateDiff('second', p.at, o.ts)) <= 3600
    GROUP BY o.event_id
  )`;
};

/** Money tied to the AI visits, per visit, in the project's currency: orders, and Stripe payments that aren't one. */
const MONEY = `
  SELECT session_id, sum(micros * __fx) AS money, countIf(__fx = 0 AND micros != 0) AS nofx FROM ${withFx(`
    SELECT session_id, day, toString(currency) AS currency, toFloat64(value_micros) * sample_rate AS micros, {pcur:String} AS __pc FROM events
    WHERE project_id = {p:String} AND day BETWEEN {from:Date} AND {to:Date} AND is_bot = 0 AND type = 'order' AND session_id IN (SELECT session_id FROM ai)
    UNION ALL
    SELECT who.session_id AS session_id, pay.day AS day, pay.currency AS currency, toFloat64(pay.amount_micros) AS micros, {pcur:String} AS __pc
    FROM (${STRIPE(`SELECT event_id, distinct_id, ts, toString(currency) AS currency, value_micros FROM events
      WHERE project_id = {p:String} AND day BETWEEN {before:Date} AND {after:Date} AND is_bot = 0 AND type = 'order' AND distinct_id != ''`)}
    ) AS pay
    -- the person's latest visit that started at or before the payment, whatever its channel; an erased person has none
    ASOF INNER JOIN (
      SELECT DISTINCT e.distinct_id AS distinct_id, e.session_id AS session_id, s.started_at AS started_at
      FROM events AS e INNER JOIN (
        SELECT session_id, min(started_at) AS started_at FROM sessions WHERE project_id = {p:String} AND day BETWEEN {before:Date} AND {to:Date} GROUP BY session_id
      ) AS s ON s.session_id = e.session_id
      WHERE e.project_id = {p:String} AND e.day BETWEEN {before:Date} AND {to:Date} AND e.is_bot = 0 AND e.distinct_id != '' AND e.person_id NOT IN ${ERASED}
    ) AS who ON who.distinct_id = pay.distinct_id AND pay.at >= who.started_at
    WHERE who.session_id IN (SELECT session_id FROM ai)`)}
  GROUP BY session_id`;

/**
 * The people who said an assistant sent them (`heard_from`): `ps`, each visit of the period with its person (`who`), its
 * conversions, its orders in the project's currency and whether it has such an answer; `per`, each person who answered,
 * over all their visits; `stripe`, the Stripe money by `distinct_id` that isn't one of their `order` events (`STRIPE`).
 */
const SELF = (conv: string) => `
  ps AS (
    SELECT session_id, max(sample_rate) AS w, ${conv} AS conv, groupUniqArrayIf(distinct_id, distinct_id != '') AS ids,
      multiIf(max(actor) != ${ZERO}, toString(max(actor)), notEmpty(ids), concat('d:', arraySort(ids)[1]), concat('s:', toString(session_id))) AS who,
      sumIf(toFloat64(value_micros) * sample_rate * __fx, type = 'order') AS money, countIf(type = 'order' AND __fx = 0 AND value_micros != 0) AS nofx,
      countIf(type = 'custom' AND name = 'heard_from' AND props['heard_ai'] != '') > 0 AS answered, session_id IN (SELECT session_id FROM ai) AS in_levels
    FROM ${withFx(`SELECT *, {pcur:String} AS __pc FROM (${actorEvents("AND e.type NOT IN ('identify', 'group', 'set')")})`)}
    GROUP BY session_id
  ),
  per AS (
    SELECT who, max(w) AS pw, sum(w * conv) AS pconv, sum(money) AS pmoney, sum(nofx) AS pnofx, max(in_levels) AS palso, groupUniqArrayArray(ids) AS pids
    FROM ps GROUP BY who HAVING max(answered) = 1
  ),
  stripe AS (
    SELECT distinct_id, sum(micros * __fx) AS money, countIf(__fx = 0 AND micros != 0) AS nofx FROM ${withFx(`
      SELECT distinct_id, day, currency, toFloat64(amount_micros) AS micros, {pcur:String} AS __pc FROM (${STRIPE(`SELECT e.event_id AS event_id, e.distinct_id AS distinct_id, e.ts AS ts, toString(e.currency) AS currency, e.value_micros AS value_micros
        FROM events AS e WHERE e.project_id = {p:String} AND e.day BETWEEN {before:Date} AND {after:Date} AND (e.is_bot = 0 OR ${SERVER}) AND e.type = 'order' AND e.distinct_id != ''`)})`)}
    GROUP BY distinct_id
  )`;

/** Throws unless `defs` has a definition for each of `ctx.conversions`, so a missing list can't read as no conversions. */
export function checkChainDefs(ctx: ProjectContext, defs: ConversionDef[]) {
  const missing = ctx.conversions.filter(k => !defs.some(d => d.key === k));
  if (missing.length) throw new Error(`aiChain needs the project's conversion definitions (missing: ${missing.join(", ")})`);
}

/** "1 amount had … its day and is", "2 amounts had … their day and are". */
const amounts = (n: number, of = "") => n === 1 ? `1 amount${of} had no exchange rate for its day and is` : `${n} amounts${of} had no exchange rate for their day and are`;

/** Nothing to show: no AI assistants visit, no live fetch and no one who said an assistant sent them. */
export const chainIsEmpty = (c: AiChain) => c.levels.every(l => !l.sessions) && !c.routes.length && !c.self_reported.people;

/**
 * The chain for a period in the project's days. `defs` are the project's conversion definitions (Postgres
 * `conversion_def`); one is needed for each of `ctx.conversions` (`checkChainDefs`).
 */
export async function aiChain(ch: ClickHouseClient, ctx: ProjectContext, periodIn: SpecInput["period"], defs: ConversionDef[]): Promise<AiChain> {
  checkChainDefs(ctx, defs);
  const period = checkPeriod(periodIn as never, ctx);
  const currency = (ctx.currency ?? "EUR").toUpperCase();
  const params: Record<string, unknown> = { p: ctx.projectId, project: ctx.projectId, before: addDays(period.from, -1), after: addDays(period.to, 1), from: period.from, to: period.to, win: CHAIN_WINDOW_MS, pcur: currency };
  const conds = defs.filter(d => ctx.conversions.includes(d.key)).map((d, i) => conversionCondition(d, i, params));
  const conv = conds.length ? conds.map(c => `toUInt64(countIf(${c}) > 0)`).join(" + ") : "toUInt64(0)";
  const q = async <T>(query: string) => (await (await ch.query({ query, query_params: params, format: "JSONEachRow", clickhouse_settings: { max_execution_time: CHAIN_SECONDS } })).json()) as T[];

  const [levels, routes, [left], [self]] = await Promise.all([
    q<{ level: ChainLevel; sessions: string; conversions: string; micros: number; nofx: string; lag: number }>(`WITH ${LEVELS},
      cv AS (
        SELECT session_id, ${conv} AS conv FROM events
        WHERE project_id = {p:String} AND day BETWEEN {from:Date} AND {to:Date} AND is_bot = 0 AND type NOT IN ('identify', 'group', 'set') AND session_id IN (SELECT session_id FROM ai)
        GROUP BY session_id
      ),
      mo AS (${MONEY})
      SELECT level, sum(w) AS sessions, sum(w * cv.conv) AS conversions, sum(mo.money) AS micros, sum(mo.nofx) AS nofx,
        quantileExactInclusiveIf(0.5)(page_lag, level = 'fetched_page') AS lag
      FROM lv LEFT JOIN cv ON cv.session_id = lv.session_id LEFT JOIN mo ON mo.session_id = lv.session_id
      GROUP BY level`),
    q<{ route: string; user_fetches: string; matched: string }>(`WITH ${LEVELS}
      SELECT route, sum(f) AS user_fetches, sum(m) AS matched FROM (
        SELECT toString(route) AS route, count() AS f, toUInt64(0) AS m FROM events
        WHERE project_id = {p:String} AND day BETWEEN {from:Date} AND {to:Date} AND ${FETCH} GROUP BY route
        UNION ALL
        SELECT entry_route, toUInt64(0), sum(w) FROM lv WHERE level = 'fetched_page' GROUP BY entry_route
      ) GROUP BY route ORDER BY matched DESC, user_fetches DESC, route LIMIT ${ROUTES}`),
    q<{ micros: number; nofx: string }>(`SELECT sum(toFloat64(amount_micros) * __fx) AS micros, countIf(__fx = 0 AND amount_micros != 0) AS nofx FROM ${withFx(`
      SELECT day, toString(currency) AS currency, amount_micros, {pcur:String} AS __pc FROM src_revenue FINAL
      WHERE project_id = {p:String} AND day BETWEEN {from:Date} AND {to:Date} AND ${PAID} AND NOT (source = 'stripe' AND distinct_id != '')`)}`),
    q<{ people: number; conversions: number; micros: number; nofx: string; also: number }>(`WITH ${LEVELS}, ${SELF(conv)}
      SELECT sum(pw) AS people, sum(pconv) AS conversions, sum(pmoney + smoney) AS micros, sum(pnofx + snofx) AS nofx, sum(pw * palso) AS also FROM (
        SELECT who, any(pw) AS pw, any(pconv) AS pconv, any(pmoney) AS pmoney, any(pnofx) AS pnofx, any(palso) AS palso, sum(s.money) AS smoney, sum(s.nofx) AS snofx
        FROM per LEFT ARRAY JOIN pids AS id LEFT JOIN stripe AS s ON s.distinct_id = id GROUP BY who
      )`),
  ]);

  const money = (micros: number) => Math.round((Number(micros) || 0) / 10_000) / 100;
  const by = new Map(levels.map(r => [r.level, r]));
  const lag = by.get("fetched_page")?.lag;
  const nofx = levels.reduce((n, r) => n + Number(r.nofx), 0) + Number(left?.nofx ?? 0), selfNofx = Number(self?.nofx ?? 0);
  // the people who said an assistant sent them may have the same amounts as the levels: noted apart, never added up
  const moneyNote = [nofx ? `${amounts(nofx)} left out of the money.` : "",
    selfNofx ? `${amounts(selfNofx, " of self_reported people")} left out of their money.` : ""].filter(Boolean).join(" ");
  return {
    levels: CHAIN_LEVELS.map(level => {
      const r = by.get(level);
      return { level, sessions: Number(r?.sessions ?? 0), conversions: Number(r?.conversions ?? 0), revenue: money(r?.micros ?? 0) };
    }),
    routes: routes.map(r => ({ route: r.route, user_fetches: Number(r.user_fetches), matched_sessions: Number(r.matched) })),
    median_lag_seconds: lag == null || !Number.isFinite(Number(lag)) ? null : Math.round(Number(lag)),
    revenue_left_out: money(left?.micros ?? 0),
    self_reported: { people: Number(self?.people ?? 0), conversions: Number(self?.conversions ?? 0), revenue: money(self?.micros ?? 0), also_in_levels: Number(self?.also ?? 0) },
    currency,
    note: CHAIN_NOTE,
    ...(moneyNote ? { money_note: moneyNote } : {}),
  };
}
