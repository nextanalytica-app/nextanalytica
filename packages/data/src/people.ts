/**
 * The person kinds of `query` (DATA-ARCHITECTURE §7.19): funnels, retention and paths. They need the order of events per
 * person, so they read `events` (not rollups), joined through `person_distinct_id` so a merge carries old events to
 * the surviving person. They count consented and identified people only; every answer says what share of the
 * period's visits that was, so an agent never mistakes it for all traffic. Paths are per visit, so they cover everyone.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { z } from "zod";
import { isPlace, PLACE_LABELS } from "./catalog.ts";
import { conversionCondition, type ConversionDef } from "./rollup.ts";
import { checkPeriod, PERIOD_PRESETS, SpecError, type Period, type ProjectContext } from "./spec.ts";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const PeriodSpec = z.union([z.enum(PERIOD_PRESETS), z.object({ from: day, to: day }), z.object({ last_days: z.number().int().min(1).max(3650) })]);
/** A step: a custom/click event by name, a page (path, `*` at the end for a prefix), or a project conversion. */
export const Step = z.union([z.object({ event: z.string().min(1) }), z.object({ page: z.string().min(1) }), z.object({ conversion: z.string().min(1) })]);
type StepT = z.infer<typeof Step>;

export const FunnelSpec = z.object({
  kind: z.literal("funnel"),
  steps: z.array(Step).min(2).max(10),
  window_days: z.number().int().min(1).max(90).default(7),
  breakdown: z.enum(["channel", "device", "country", "region", "city", "utm_campaign", "landing_route"]).optional(),
  period: PeriodSpec,
});
export const RetentionSpec = z.object({
  kind: z.literal("retention"),
  start: Step.optional(),                         // default: the person's first visit in the period
  return: Step.optional(),                        // default: any visit
  unit: z.enum(["day", "week"]).default("week"),
  intervals: z.number().int().min(2).max(12).default(6),
  period: PeriodSpec,
});
export const PathsSpec = z.object({
  kind: z.literal("paths"),
  start: Step.optional(),
  end: Step.optional(),
  depth: z.number().int().min(1).max(5).default(3),
  limit: z.number().int().min(1).max(50).default(15),
  period: PeriodSpec,
});
export type PeopleSpec = z.input<typeof FunnelSpec> | z.input<typeof RetentionSpec> | z.input<typeof PathsSpec>;

export const ZERO = "toUUID('00000000-0000-0000-0000-000000000000')";
/**
 * The people erased in a project (`forget_person`, §7.18). Reads check this list, not only `is_deleted`: an ingest that
 * still had the person cached may write them again, and an erased person must stay out of every answer until the
 * purge has removed their rows.
 */
/** A row from the site's own server or its CDP (apps/edge server.ts, cdp.ts): a person's event, never a visit. */
export const SERVER = "(e.is_bot = 1 AND e.bot_name = 'Server')";
export const ERASED = "(SELECT toUUID(subject) FROM erasures WHERE project_id = {project:String} AND kind = 'person')";

/**
 * Events with the surviving person of each id, for one project and period. An id is deleted only by an erasure (a
 * merge moves ids, it never deletes them), so events of a deleted id and of an erased person are left out entirely.
 * Bots are left out, except the "Server" sender: a site's own server events (`POST /s`) and its CDP's calls (`POST
 * /cdp`) are what that person did, stored as a sender so they never make a visit. A read that counts visits counts
 * `is_bot = 0` only (SERVER, above).
 */
export const actorEvents = (extraWhere = "") => `
  SELECT e.*, if(m.pid != ${ZERO}, m.pid, e.person_id) AS actor
  FROM events AS e
  LEFT JOIN (
    SELECT distinct_id, argMax(person_id, version) AS pid, argMax(is_deleted, version) AS gone FROM person_distinct_id
    WHERE project_id = {project:String} GROUP BY distinct_id
  ) AS m ON m.distinct_id = e.distinct_id
  WHERE e.project_id = {project:String} AND e.day BETWEEN {from:Date} AND {to:Date} AND (e.is_bot = 0 OR ${SERVER}) AND m.gone = 0
    AND e.person_id NOT IN ${ERASED} AND if(m.pid != ${ZERO}, m.pid, e.person_id) NOT IN ${ERASED} ${extraWhere}`;

export function stepCond(step: StepT, i: number, params: Record<string, unknown>, defs: ConversionDef[]): string {
  if ("event" in step) { params[`se${i}`] = step.event; return `(type IN ('custom', 'click') AND name = {se${i}:String})`; }
  if ("page" in step) {
    const prefix = step.page.endsWith("*");
    params[`sp${i}`] = prefix ? step.page.slice(0, -1) : step.page;
    return `(type = 'pageview' AND ${prefix ? `startsWith(path, {sp${i}:String})` : `path = {sp${i}:String}`})`;
  }
  const def = defs.find(d => d.key === step.conversion);
  if (!def) throw new SpecError(`Unknown conversion "${step.conversion}".`, defs.length ? `This project's conversions: ${defs.map(d => d.key).join(", ")}.` : "This project has no conversions yet.");
  // the rule's own parameters get a step-specific index so two steps never share a name
  return conversionCondition(def, 100 + i, params);
}

const stepName = (s: StepT) => ("event" in s ? `event ${s.event}` : "page" in s ? `page ${s.page}` : `conversion ${s.conversion}`);

/** What share of the period's visits had a known person: the honest coverage line every person answer carries. */
async function coverage(ch: ClickHouseClient, ctx: ProjectContext, p: Period) {
  const res = await ch.query({
    query: `SELECT uniqExact(session_id) AS visits, uniqExactIf(session_id, person_id != ${ZERO}) AS known FROM sessions
            WHERE project_id = {project:String} AND day BETWEEN {from:Date} AND {to:Date}`,
    query_params: { project: ctx.projectId, from: p.from, to: p.to }, format: "JSON",
  });
  const r = ((await res.json()) as { data: { visits: string; known: string }[] }).data[0];
  const visits = Number(r?.visits ?? 0), known = Number(r?.known ?? 0);
  return `${visits ? Math.round((known / visits) * 100) : 0}% of the period's ${visits} visits were by consented or identified people; the rest can't be followed and aren't in this answer.`;
}

async function rows<T>(ch: ClickHouseClient, query: string, query_params: Record<string, unknown>) {
  const res = await ch.query({ query, query_params, format: "JSON" });
  return ((await res.json()) as { data: T[] }).data;
}

export async function runFunnel(ch: ClickHouseClient, input: z.input<typeof FunnelSpec>, ctx: ProjectContext, defs: ConversionDef[]) {
  const spec = FunnelSpec.parse(input);
  const period = checkPeriod(spec.period, ctx);
  const params: Record<string, unknown> = { project: ctx.projectId, from: period.from, to: period.to, win: spec.window_days * 86400 };
  const conds = spec.steps.map((s, i) => stepCond(s, i, params, defs));
  // region and city read as the labels `query` gives ("Lviv, UA", "Portland, Oregon, US"), from the same expression
  const bd = spec.breakdown ? (spec.breakdown === "landing_route" ? "route" : isPlace(spec.breakdown) ? PLACE_LABELS[spec.breakdown as keyof typeof PLACE_LABELS] : spec.breakdown) : null;
  const query = `
SELECT ${bd ? "b" : "''"} AS b, ${conds.map((_, i) => `countIf(level >= ${i + 1}) AS s${i + 1}`).join(", ")},
  ${conds.slice(1).map((_, i) => `medianIf(t${i + 2} - t${i + 1}, level >= ${i + 2}) AS m${i + 2}`).join(", ") || "0 AS m0"}
FROM (
  SELECT actor, windowFunnel({win:UInt64})(toDateTime(ts), ${conds.join(", ")}) AS level,
    ${bd ? `argMinIf(${bd}, ts, ${conds[0]}) AS b,` : ""}
    ${conds.map((c, i) => `minIf(toUnixTimestamp(ts), ${c}) AS t${i + 1}`).join(", ")}
  FROM (${actorEvents()}) WHERE actor != ${ZERO}
  GROUP BY actor
)
WHERE level >= 1
${bd ? "GROUP BY b ORDER BY s1 DESC LIMIT 20" : ""}`;
  const data = await rows<Record<string, string>>(ch, query, params);
  const shape = (r: Record<string, string>) => spec.steps.map((s, i) => {
    const n = Number(r[`s${i + 1}`] ?? 0), first = Number(r.s1 ?? 0), prev = i ? Number(r[`s${i}`] ?? 0) : n;
    return { step: stepName(s), people: n, from_first: first ? n / first : null, from_previous: prev ? n / prev : null,
      median_seconds_from_previous: i ? Number(r[`m${i + 1}`] ?? 0) || null : null };
  });
  return {
    kind: "funnel" as const, period, window_days: spec.window_days,
    breakdown: bd ? data.map(r => ({ value: r.b, steps: shape(r) })) : undefined,
    steps: bd ? undefined : shape(data[0] ?? {}),
    notes: [`People who did the first step in the period and the next steps within ${spec.window_days} days, in this order.`, await coverage(ch, ctx, period)],
  };
}

export async function runRetention(ch: ClickHouseClient, input: z.input<typeof RetentionSpec>, ctx: ProjectContext, defs: ConversionDef[]) {
  const spec = RetentionSpec.parse(input);
  const period = checkPeriod(spec.period, ctx);
  const params: Record<string, unknown> = { project: ctx.projectId, from: period.from, to: period.to };
  const start = spec.start ? stepCond(spec.start, 0, params, defs) : "type = 'pageview'";
  const ret = spec.return ? stepCond(spec.return, 1, params, defs) : "type = 'pageview'";
  const unit = spec.unit === "week" ? "toMonday" : "toDate";
  const add = spec.unit === "week" ? "addWeeks" : "addDays";
  const query = `
SELECT cohort, count() AS size, sumForEach(arrayMap(i -> toUInt64(i = 0 OR has(periods, ${add}(cohort, i))), range({n:UInt8}))) AS kept
FROM (
  SELECT actor, ${unit}(minIf(day, ${start})) AS cohort, groupUniqArrayIf(${unit}(day), ${ret}) AS periods
  FROM (${actorEvents()}) WHERE actor != ${ZERO}
  GROUP BY actor HAVING countIf(${start}) > 0
)
GROUP BY cohort ORDER BY cohort`;
  params.n = spec.intervals;
  const data = await rows<{ cohort: string; size: string; kept: string[] }>(ch, query, params);
  const today = ctx.today;
  return {
    kind: "retention" as const, period, unit: spec.unit,
    cohorts: data.map(r => {
      const size = Number(r.size);
      return {
        cohort: r.cohort, people: size,
        // a later interval that hasn't happened yet is null, not 0
        retained: r.kept.map((k, i) => (addUnit(r.cohort, i, spec.unit) > today ? null : size ? Number(k) / size : null)),
      };
    }),
    notes: [`Of the people who ${spec.start ? `did ${stepName(spec.start)}` : "visited"} in each ${spec.unit}, the share who ${spec.return ? `did ${stepName(spec.return)}` : "came back"} in each later ${spec.unit}. Interval 0 is the ${spec.unit} itself. A ${spec.unit} that hasn't started is null; the current ${spec.unit} is not over, so its share can still grow.`, await coverage(ch, ctx, period)],
  };
}

function addUnit(d: string, i: number, unit: "day" | "week") {
  const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + i * (unit === "week" ? 7 : 1)); return t.toISOString().slice(0, 10);
}

export async function runPaths(ch: ClickHouseClient, input: z.input<typeof PathsSpec>, ctx: ProjectContext, defs: ConversionDef[]) {
  const spec = PathsSpec.parse(input);
  if (spec.start && spec.end) throw new SpecError("Ask for paths after a start or before an end, not both.");
  const period = checkPeriod(spec.period, ctx);
  const params: Record<string, unknown> = { project: ctx.projectId, from: period.from, to: period.to, depth: spec.depth, lim: spec.limit };
  const anchor = spec.start ? stepCond(spec.start, 0, params, defs) : spec.end ? stepCond(spec.end, 0, params, defs) : null;
  // one array per visit: the pages in order, and `idx`, how many pages were seen up to the anchor
  const pageAnchor = !!(spec.start ?? spec.end) && "page" in (spec.start ?? spec.end)!;
  const slice = spec.start ? "arraySlice(pages, idx + 1, {depth:UInt8})"
    : spec.end ? (pageAnchor
      ? "arraySlice(pages, greatest(1, idx - {depth:UInt8}), idx - greatest(1, idx - {depth:UInt8}))"
      : "arraySlice(pages, greatest(1, idx - {depth:UInt8} + 1), idx - greatest(1, idx - {depth:UInt8} + 1) + 1)")
    : "arraySlice(pages, 1, {depth:UInt8})";
  const query = `
SELECT path, count() AS visits FROM (
  SELECT arrayStringConcat(${slice}, ' → ') AS path
  FROM (
    SELECT session_id,
      arrayMap(x -> x.2, arraySort(x -> x.1, groupArrayIf((ts, route), type = 'pageview'))) AS pages,
      ${anchor ? `arrayCount(t -> t <= minIf(ts, ${anchor}), groupArrayIf(ts, type = 'pageview'))` : "0"} AS idx
    FROM events WHERE project_id = {project:String} AND day BETWEEN {from:Date} AND {to:Date} AND is_bot = 0
    GROUP BY session_id
    ${anchor ? `HAVING countIf(${anchor}) > 0` : ""}
  )
)
WHERE path != ''
GROUP BY path ORDER BY visits DESC, path LIMIT {lim:UInt8}`;
  const data = await rows<{ path: string; visits: string }>(ch, query, params);
  return {
    kind: "paths" as const, period,
    paths: data.map(r => ({ path: r.path, visits: Number(r.visits) })),
    notes: [spec.start ? `The pages visits went to after ${stepName(spec.start)}, up to ${spec.depth} steps.` : spec.end ? `The pages visits went through before ${stepName(spec.end)}, up to ${spec.depth} steps.` : `The first ${spec.depth} pages of visits.`, "Paths are per visit, so they include visitors who haven't consented."],
  };
}
