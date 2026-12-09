/**
 * The people tools (DATA-ARCHITECTURE §7.7, §7.18): who is on the site now, one person, and lists of people.
 * People exist only after consent; every answer about them says so. Erasure is respected: a deleted person or id
 * (`is_deleted`) is never returned.
 */
import { PAID } from "./compile.ts";
import { TupleParam, type ClickHouseClient } from "@clickhouse/client";
import { z } from "zod";
import { actorEvents, ERASED, Step, stepCond } from "./people.ts";
import type { ConversionDef } from "./rollup.ts";
import { checkPeriod, PERIOD_PRESETS, SpecError, type ProjectContext } from "./spec.ts";

const ZERO = "toUUID('00000000-0000-0000-0000-000000000000')";
const json = async <T>(ch: ClickHouseClient, query: string, query_params: Record<string, unknown>) =>
  ((await (await ch.query({ query, query_params, format: "JSON" })).json()) as { data: T[] }).data;
const props = (s: string | undefined): Record<string, unknown> => { try { return s ? JSON.parse(s) : {}; } catch { return {}; } };

/** Visitors and pages in the last five minutes. */
export async function getLive(ch: ClickHouseClient, ctx: ProjectContext, now = new Date()) {
  const since = new Date(now.getTime() - 5 * 60_000).toISOString().replace("T", " ").replace("Z", "");
  const params = { project: ctx.projectId, since };
  const where = "project_id = {project:String} AND ts >= {since:DateTime64(3)} AND is_bot = 0";
  const [t] = await json<{ visitors: string; views: string }>(ch,
    // A visitor per visit, as `sessions` has it: the person when any of its events has one (consent can come after the
    // page view, as on Shopify), else the visit's hash; never both for one visit. Events without a visit stay apart.
    `SELECT uniqExact(v) AS visitors, sum(n) AS views FROM (SELECT if(max(person_id) != ${ZERO}, toString(max(person_id)), toString(max(visitor_id))) AS v,
      countIf(type = 'pageview') AS n FROM events WHERE ${where}
      GROUP BY session_id, if(session_id = 0, if(person_id != ${ZERO}, toString(person_id), toString(visitor_id)), ''))`, params);
  const pages = await json<{ route: string; visitors: string }>(ch,
    `SELECT route, uniqExact(session_id) AS visitors FROM events WHERE ${where} AND type = 'pageview' GROUP BY route ORDER BY visitors DESC LIMIT 10`, params);
  const channels = await json<{ channel: string; visitors: string }>(ch,
    `SELECT channel, uniqExact(session_id) AS visitors FROM events WHERE ${where} GROUP BY channel ORDER BY visitors DESC LIMIT 5`, params);
  return {
    visitors_now: Number(t?.visitors ?? 0), page_views_5_min: Number(t?.views ?? 0),
    pages: pages.map(p => ({ route: p.route, visitors: Number(p.visitors) })),
    channels: channels.map(c => ({ channel: c.channel, visitors: Number(c.visitors) })),
    notes: ["The last five minutes, as events arrive (a few seconds behind)."],
  };
}

/** One person: properties, ids, groups, first and last seen, and their latest events. */
export async function getPerson(ch: ClickHouseClient, ctx: ProjectContext, id: string) {
  const params: Record<string, unknown> = { project: ctx.projectId };
  const hit = await personOf(ch, ctx, id);
  if (!hit) throw new SpecError(`No person "${id}" in this project.`, "People exist only after a visitor consents or the site calls identify; use find_people to look someone up.");
  params.pid = hit.person_id;
  const [p] = await json<{ created_at: string; last_seen_at: string; is_identified: number; properties: string }>(ch,
    `SELECT created_at, last_seen_at, is_identified, properties FROM persons FINAL WHERE project_id = {project:String} AND person_id = toUUID({pid:String}) AND is_deleted = 0`, params);
  const ids = await json<{ distinct_id: string }>(ch,
    `SELECT distinct_id FROM person_distinct_id WHERE project_id = {project:String} GROUP BY distinct_id
     HAVING argMax(person_id, version) = toUUID({pid:String}) AND argMax(is_deleted, version) = 0`, params);
  params.from = addDays(ctx.today, -(ctx.keepDays - 1)); params.to = ctx.today;
  const events = await json<{ ts: string; type: string; name: string; path: string; channel: string; groups: Record<string, string> }>(ch,
    `SELECT ts, type, name, path, channel, group_keys AS groups FROM (${actorEvents()}) WHERE actor = toUUID({pid:String}) ORDER BY ts DESC LIMIT 100`, params);
  const visits = await json<{ n: string; first: string }>(ch,
    `SELECT uniqExactIf(session_id, is_bot = 0) AS n, min(ts) AS first FROM (${actorEvents()}) WHERE actor = toUUID({pid:String})`, params); // server and CDP events are no visit
  // their paid orders from the revenue sources, by any of their ids (a device, a Shopify customer), newest first
  params.ids = ids.map(x => x.distinct_id);
  const orders = await json<{ ref_id: string; source: string; at: string; amount: number; currency: string; status: string }>(ch,
    `SELECT ref_id, source, at, amount_micros / 1e6 AS amount, currency, status FROM src_revenue FINAL
     WHERE project_id = {project:String} AND (customer_ref IN {ids:Array(String)} OR (customer_ref = '' AND distinct_id IN {ids:Array(String)})) AND ${PAID} ORDER BY at DESC LIMIT 50`, params);
  const total: Record<string, number> = {};
  for (const o of orders) total[o.currency] = Math.round(((total[o.currency] ?? 0) + Number(o.amount)) * 100) / 100;
  return {
    orders: orders.map(o => ({ ref: o.ref_id, source: o.source, at: o.at, amount: Number(o.amount), currency: o.currency })), orders_total: total,
    person_id: hit.person_id, identified: !!p?.is_identified, ids: ids.map(x => x.distinct_id),
    properties: props(p?.properties), groups: Object.assign({}, ...events.map(e => e.groups).filter(g => g && Object.keys(g).length)),
    first_seen: p?.created_at, last_seen: p?.last_seen_at, visits_in_kept_window: Number(visits[0]?.n ?? 0),
    recent_events: events.map(e => ({ at: e.ts, type: e.type, name: e.name || undefined, path: e.path || undefined, channel: e.channel || undefined })),
    notes: [`Events from the kept window only (${ctx.keepDays} days); older history is gone.`],
  };
}

/** Who a set of people is: what they did (and didn't) in a period, how often, and a property. Also a cohort's definition. */
export const PeopleRule = z.object({
  did: Step.optional(),
  did_not: Step.optional(),
  property: z.object({ key: z.string().regex(/^[\w.$-]{1,64}$/), value: z.string() }).optional(),
  min_times: z.number().int().min(1).max(100).default(1),
  period: z.union([z.enum(PERIOD_PRESETS), z.object({ from: z.string(), to: z.string() }), z.object({ last_days: z.number().int().min(1) })]).default("last_30_days"),
});
export type PeopleRuleInput = z.input<typeof PeopleRule>;

export const FindPeopleSpec = PeopleRule.extend({ limit: z.number().int().min(1).max(50).default(20) });

/** A saved cohort as the reads need it: its key and the moment its membership was last computed. */
export interface CohortRef { key: string; computed_at: string }

/**
 * The people a rule matches, as SQL: `actor`, `times`, `last` and `properties`, one row per person. Every person is
 * consented or identified, has a live `persons` row and was not erased.
 */
function matchPeople(rule: z.output<typeof PeopleRule>, ctx: ProjectContext, defs: ConversionDef[], params: Record<string, unknown>, cohort?: CohortRef) {
  const period = checkPeriod(rule.period, ctx);
  Object.assign(params, { project: ctx.projectId, from: period.from, to: period.to, min: rule.min_times });
  const did = rule.did ? stepCond(rule.did, 0, params, defs) : "1";
  const not = rule.did_not ? stepCond(rule.did_not, 1, params, defs) : "0";
  if (rule.property) { params.pk = rule.property.key; params.pv = rule.property.value; }
  if (cohort) { params.ck = cohort.key; params.cat = cohort.computed_at; }
  const matches = `
    SELECT actor, countIf(${did}) AS times, max(ts) AS last FROM (${actorEvents()}) WHERE actor != ${ZERO}
    ${cohort ? "AND actor IN (SELECT person_id FROM cohort_people WHERE project_id = {project:String} AND cohort_key = {ck:String} AND computed_at = {cat:DateTime})" : ""}
    GROUP BY actor HAVING times >= {min:UInt16} AND countIf(${not}) = 0`;
  const sql = `
    SELECT m.actor AS actor, m.times AS times, m.last AS last, p.properties AS properties
    FROM (${matches}) AS m
    JOIN (SELECT person_id, properties FROM persons FINAL WHERE project_id = {project:String} AND is_deleted = 0 AND person_id NOT IN ${ERASED}) AS p ON p.person_id = m.actor
    ${rule.property ? "WHERE JSONExtractString(p.properties, {pk:String}) = {pv:String}" : ""}`;
  return { sql, period };
}

/** People matching what they did (and didn't) in a period, a property, or a saved cohort: how many, and the first `limit`. */
export async function findPeople(ch: ClickHouseClient, ctx: ProjectContext, input: z.input<typeof FindPeopleSpec>, defs: ConversionDef[], cohort?: CohortRef) {
  const spec = FindPeopleSpec.parse(input);
  if (!spec.did && !spec.property && !cohort) throw new SpecError("Say what the people did, a property they have, or a cohort.", "For example {did: {page: \"/pricing\"}, min_times: 3}.");
  const params: Record<string, unknown> = { lim: spec.limit };
  const { sql, period } = matchPeople(spec, ctx, defs, params, cohort);
  const [c] = await json<{ n: string }>(ch, `SELECT count() AS n FROM (${sql})`, params);
  const rows = await json<{ actor: string; times: string; last: string; properties: string }>(ch, `${sql} ORDER BY times DESC, last DESC LIMIT {lim:UInt8}`, params);
  return {
    count: Number(c?.n ?? 0), period, ...(cohort ? { cohort: cohort.key } : {}),
    people: rows.map(r => ({ person_id: r.actor, times: Number(r.times), last_seen: r.last, properties: props(r.properties) })),
    notes: ["Only people who consented or were identified; anonymous visitors can't be listed.", "Use the list with a connector only when the person asked, and only for what they asked."],
  };
}

/**
 * A cohort's membership, computed now (§7.18): every person its rule matches goes into `cohort_people` under one
 * `computed_at`, which the caller keeps with the cohort; older rows are removed before it returns. The removal waits for
 * its mutation (`mutations_sync`), so a caller can't queue them faster than ClickHouse applies them on a table every
 * project shares (security audit 2026-11-18).
 */
export async function computeCohort(ch: ClickHouseClient, ctx: ProjectContext, key: string, rule: PeopleRuleInput, defs: ConversionDef[], now = new Date()) {
  const parsed = PeopleRule.parse(rule);
  if (!parsed.did && !parsed.property) throw new SpecError("A cohort needs what the people did or a property they have.", "For example {did: {conversion: \"demo\"}, period: \"last_30_days\"}.");
  const computed_at = now.toISOString().slice(0, 19).replace("T", " ");
  const params: Record<string, unknown> = { key, at: computed_at };
  const { sql } = matchPeople(parsed, ctx, defs, params);
  await ch.command({
    query: `INSERT INTO cohort_people (project_id, cohort_key, person_id, computed_at) SELECT {project:String}, {key:String}, actor, {at:DateTime} FROM (${sql})`,
    query_params: params,
  });
  const [c] = await json<{ n: string }>(ch, "SELECT count() AS n FROM cohort_people WHERE project_id = {project:String} AND cohort_key = {key:String} AND computed_at = {at:DateTime}", params);
  await ch.command({
    query: "ALTER TABLE cohort_people DELETE WHERE project_id = {project:String} AND cohort_key = {key:String} AND computed_at < {at:DateTime}",
    query_params: params, clickhouse_settings: { mutations_sync: "1" },
  });
  return { computed_at, size: Number(c?.n ?? 0) };
}

/** Removes a cohort's membership rows (the cohort itself is a Postgres row), waiting for the mutation as computeCohort does. */
export async function dropCohort(ch: ClickHouseClient, projectId: string, key: string) {
  await ch.command({ query: "ALTER TABLE cohort_people DELETE WHERE project_id = {project:String} AND cohort_key = {key:String}", query_params: { project: projectId, key }, clickhouse_settings: { mutations_sync: "1" } });
}

// ---- erasure (§7.18, §7.10)

/** The live person of a person id, a distinct id or a user id, unless erased. */
async function personOf(ch: ClickHouseClient, ctx: ProjectContext, id: string) {
  const params = { project: ctx.projectId, id };
  const [hit] = await json<{ person_id: string }>(ch, /^[0-9a-f-]{36}$/i.test(id)
    ? `SELECT toString(pid) AS person_id FROM (SELECT person_id AS pid FROM persons FINAL WHERE project_id = {project:String} AND person_id = toUUID({id:String}) AND is_deleted = 0) WHERE pid NOT IN ${ERASED}`
    : `SELECT toString(pid) AS person_id FROM (
         SELECT argMax(person_id, version) AS pid FROM person_distinct_id WHERE project_id = {project:String} AND distinct_id = {id:String}
         GROUP BY distinct_id HAVING argMax(is_deleted, version) = 0) WHERE pid NOT IN ${ERASED}`, params);
  return hit;
}

/** Every id whose latest row points to the person: the ids forgetPerson erases, and previewForget counts. */
const idsOf = async (ch: ClickHouseClient, params: { project: string; pid: string }) => (await json<{ distinct_id: string }>(ch,
  `SELECT distinct_id FROM person_distinct_id WHERE project_id = {project:String} GROUP BY distinct_id HAVING argMax(person_id, version) = toUUID({pid:String})`, params))
  .map(r => r.distinct_id);

/** What `forget_person` would erase, without erasing it: null when no one has that id. */
export async function previewForget(ch: ClickHouseClient, ctx: ProjectContext, id: string) {
  const hit = await personOf(ch, ctx, id);
  if (!hit) return null;
  const params = { project: ctx.projectId, pid: hit.person_id };
  const ids = await idsOf(ch, params);
  const [n] = await json<{ n: string }>(ch,
    `SELECT count() AS n FROM events WHERE project_id = {project:String} AND (person_id = toUUID({pid:String}) OR distinct_id IN {ids:Array(String)})`, { ...params, ids });
  return { person: hit.person_id, events: Number(n?.n ?? 0), ids: ids.length };
}

/**
 * `forget_person`: the person and every id they had are marked deleted and the erasure recorded. Every read leaves
 * them out from now on (they check `erasures`); `purgeErasures` removes their rows from storage within 30 days.
 */
export async function forgetPerson(ch: ClickHouseClient, ctx: ProjectContext, id: string, now = new Date()) {
  const hit = await personOf(ch, ctx, id);
  if (!hit) throw new SpecError(`No person "${id}" in this project.`, "Pass a person id from find_people, or the user id or distinct id the site sent.");
  const params = { project: ctx.projectId, pid: hit.person_id };
  const ids = await idsOf(ch, params);
  const at = now.toISOString().replace("T", " ").replace("Z", "");
  // later than any version the ingest wrote (it uses the clock in microseconds)
  const version = now.getTime() * 1000 + 999;
  await ch.insert({ table: "erasures", format: "JSONEachRow", values: [{ project_id: ctx.projectId, kind: "person", subject: hit.person_id, requested_at: at, done: 0, updated: at }] });
  await ch.insert({ table: "persons", format: "JSONEachRow", values: [{ project_id: ctx.projectId, person_id: hit.person_id, created_at: at, last_seen_at: at, is_identified: 0, properties: "", version, is_deleted: 1 }] });
  if (ids.length) await ch.insert({ table: "person_distinct_id", format: "JSONEachRow", values: ids.map(d => ({ project_id: ctx.projectId, distinct_id: d, person_id: hit.person_id, version, is_deleted: 1 })) });
  return {
    forgotten: hit.person_id, ids: ids.length, distinctIds: ids,
    notes: ["Gone from every answer now. Their events, ids and properties are removed from storage within 30 days, backups included."],
  };
}

/**
 * The storage half of an erasure, for the retention job: every row of every pending erased person (events, visits, the
 * person, their ids, cohort rows, revenue rows by their ids) is deleted in one pass, checked gone from disk, and the
 * erasures marked done. The erasure row itself stays until its TTL, so reads keep leaving the person out meanwhile.
 */
export async function purgeErasures(ch: ClickHouseClient, now = new Date()) {
  const at = now.toISOString().replace("T", " ").replace("Z", "");
  // `done` is a newer version of the erasure's row (ReplacingMergeTree(updated)): later than the row it replaces, even when
  // this clock is behind the one that wrote the erasure, or the erasure stays to do and is purged again on every run
  const todo = await json<{ project_id: string; subject: string; requested_at: string; done_at: string }>(ch,
    "SELECT project_id, subject, requested_at, toString(greatest(updated + INTERVAL 1 MILLISECOND, {now:DateTime64(3, 'UTC')})) AS done_at FROM erasures FINAL WHERE kind = 'person' AND done = 0",
    { now: at });
  if (!todo.length) return { purged: 0, people: [], days: [] };
  // one lightweight DELETE per table for the whole batch; `project_id IN` first, so the sort key prunes
  const p: Record<string, unknown> = { projects: [...new Set(todo.map(e => e.project_id))], people: todo.map(e => new TupleParam([e.project_id, e.subject])) };
  const people = "project_id IN {projects:Array(String)} AND (project_id, person_id) IN {people:Array(Tuple(String, UUID))}";
  // read with the mask ignored, so a retry still finds ids a failed run masked but didn't remove
  const ids = await json<{ project_id: string; distinct_id: string }>(ch, `SELECT DISTINCT project_id, distinct_id FROM person_distinct_id WHERE ${people} SETTINGS apply_deleted_mask = 0`, p);
  p.ids = ids.map(r => new TupleParam([r.project_id, r.distinct_id]));
  // a re-pull never brings them back (a Shopify order keeps its __na in Shopify): the revenue sources' sync (in ee/) blanks them.
  // Written before any delete: a run that fails later may already have removed the ids it was read from
  if (ids.length) await ch.insert({ table: "revenue_redactions", format: "JSONEachRow", values: ids.map(r => ({ project_id: r.project_id, kind: "distinct", value: r.distinct_id, at: Math.floor(Date.now() / 1000) })) });
  const byId = "(project_id, distinct_id) IN {ids:Array(Tuple(String, String))}";
  const where: Record<string, string> = {
    events: `project_id IN {projects:Array(String)} AND ((project_id, person_id) IN {people:Array(Tuple(String, UUID))} OR ${byId})`,
    sessions: people, persons: people, cohort_people: people,
    // a revenue source's rows carry the visitor's id where the tag could tie them (E8.6)
    ...(ids.length ? { src_revenue: `project_id IN {projects:Array(String)} AND ${byId}` } : {}),
  };
  // the days whose events go: their rollups are rebuilt after (the worker's rebuild_day). Read before the deletes, the mask
  // ignored, so a retry finds rows a failed run masked
  const days = await json<{ project_id: string; day: string }>(ch, `SELECT DISTINCT project_id, toString(day) AS day FROM events WHERE ${where.events} SETTINGS apply_deleted_mask = 0`, p);
  const purge = async (tables: string[]) => {
    for (const t of tables) await ch.command({ query: `DELETE FROM ${t} WHERE ${where[t]}`, query_params: p, clickhouse_settings: { lightweight_deletes_sync: "2" } });
    // a lightweight delete only masks rows until a merge rewrites their part, and an old month may never merge again: one
    // mutation per table rewrites the masked parts now, so the rows are off the disk (and out of backups within 30 days)
    for (const t of tables) await ch.command({ query: `ALTER TABLE ${t} APPLY DELETED MASK`, clickhouse_settings: { mutations_sync: "2" } });
    // counted on disk, the mask ignored: a row left keeps every erasure of the batch pending, and the next run repeats them
    const left = (await Promise.all(tables.map(async t => [t, Number((await json<{ n: string }>(ch,
      `SELECT count() AS n FROM ${t} WHERE ${where[t]} SETTINGS apply_deleted_mask = 0`, p))[0]?.n ?? 0)] as const))).filter(([, n]) => n);
    if (left.length) throw new Error(`erasure purge: rows still stored in ${left.map(([t, n]) => `${t} (${n})`).join(", ")}; the erasures stay pending`);
  };
  await purge(Object.keys(where));
  // the ids last: until every other table is clean they stay where a retry reads them
  where.person_distinct_id = people;
  await purge(["person_distinct_id"]);
  await ch.insert({ table: "erasures", format: "JSONEachRow", values: todo.map(e => ({ project_id: e.project_id, kind: "person", subject: e.subject, requested_at: e.requested_at, done: 1, updated: e.done_at })) });
  return { purged: todo.length, people: todo.map(t => ({ projectId: t.project_id, personId: t.subject })), days: days.map(d => ({ projectId: d.project_id, day: d.day })) };
}

function addDays(d: string, n: number) { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }

/**
 * After a restore from a backup (E13.3, E13.7): the erasures from the ledger go back into `erasures`, so reads leave
 * those people out again at once and the next `purgeErasures` removes their rows from the restored storage.
 */
export async function reapplyErasures(ch: ClickHouseClient, ledger: { projectId: string; personId: string; requestedAt: Date }[], now = new Date()) {
  if (!ledger.length) return { reapplied: 0 };
  const at = now.toISOString().replace("T", " ").replace("Z", "");
  await ch.insert({ table: "erasures", format: "JSONEachRow", values: ledger.map(l => ({
    project_id: l.projectId, kind: "person", subject: l.personId, requested_at: l.requestedAt.toISOString().replace("T", " ").replace("Z", ""), done: 0, updated: at })) });
  return { reapplied: ledger.length };
}
