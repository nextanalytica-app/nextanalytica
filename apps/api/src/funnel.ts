/**
 * Where people drop between signing up and their agent's first answer (BACKLOG E7.9), for the private alpha: each
 * member's furthest step, from the data the product already keeps. Nothing new is tracked for it.
 *
 * Steps: signed up (`member`), added or joined a project (`project_role`), the tag found (`verified_at`), their agent
 * signed in (`oauth_token` or `member_client`), their agent opened a project (`get_context` in `mcp_call_log`), and
 * their agent's first answer (a successful read of the project's numbers, `ANSWER_TOOLS`), and their first scheduled skill run to the end (a `run` for
 * them that isn't a setup test, done).
 */
import type pg from "pg";

/**
 * The tools whose success is the agent's answer: they read the project's numbers. Setting up (check_setup,
 * create_project, add_domain, go_live, check_event), describing the data, skills, memory and connectors are not one, or
 * an agent that only installed the tag would count as activated.
 */
export const ANSWER_TOOLS = ["query", "get_dashboard", "find_changes", "get_live", "get_person", "get_timeline", "find_people", "list_insights",
  "seo_pages", "seo_queries", "dev_report", "check_release", "suggest_ideas"];

export const STEPS = ["signed_up", "has_project", "tag_found", "agent_signed_in", "agent_opened_project", "agent_answered", "first_schedule"] as const;
export type Step = (typeof STEPS)[number];
export interface MemberProgress { memberId: string; email: string; since: string; step: Step; client: string | null; answeredAfterHours: number | null }

/** A pool, or a row-level-security scoped connection (the admin page reads every project that way). */
type Reader = { query<R extends pg.QueryResultRow = any>(text: string, values?: unknown[]): Promise<pg.QueryResult<R>> }; // eslint-disable-line @typescript-eslint/no-explicit-any
/**
 * What one region knows about the funnel: its verified projects (and when), who had their agent open a project, each
 * person's first scheduled skill run and first answer, and per week how many projects had a successful agent call. Only
 * ids, dates and counts: a regional API hands these to dash's Admin, which merges them (one funnel across regions,
 * owner's decision 2026-11-18).
 */
export interface RegionFacts {
  verified: [projectId: string, at: string][]; opened: string[]; scheduled: [memberId: string, at: string | null][]; answered: [memberId: string, at: string][];
  /** Monday (UTC, YYYY-MM-DD) and the projects with a successful agent call that week, the last 8 weeks. */
  active: [week: string, projects: number][];
}
export async function regionFacts(db: Reader): Promise<RegionFacts> {
  const verified = (await db.query<{ id: string; at: Date }>("SELECT id, verified_at AS at FROM project WHERE verified_at IS NOT NULL AND deleted_at IS NULL"))
    .rows.map((r): [string, string] => [r.id, r.at.toISOString()]);
  // a run that's done but has no finish time (older rows) counts from when it fired; with neither it has no time
  const scheduled = (await db.query<{ for_member_id: string; at: Date | null }>(
    "SELECT for_member_id, min(COALESCE(finished_at, fired_at)) AS at FROM run WHERE status = 'done' AND NOT test AND skill_id IS NOT NULL GROUP BY 1"))
    .rows.map((r): [string, string | null] => [r.for_member_id, r.at?.toISOString() ?? null]);
  const active = (await db.query<{ week: string; n: number }>(
    `SELECT to_char(date_trunc('week', at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS week, count(DISTINCT project_id)::int AS n
     FROM mcp_call_log WHERE result = 'ok' AND at >= (date_trunc('week', now() AT TIME ZONE 'UTC') - interval '7 weeks') AT TIME ZONE 'UTC' GROUP BY 1`))
    .rows.map((r): [string, number] => [r.week, r.n]);
  const opened: string[] = [], answered: [string, string][] = [];
  for (const r of (await db.query<{ member_id: string; tool: string; first: Date }>(
    `SELECT member_id, CASE WHEN tool IN ('get_context', 'get_tag', 'list_projects') THEN 'open' ELSE 'answer' END AS tool, min(at) AS first
     FROM mcp_call_log WHERE result = 'ok' AND (tool IN ('get_context', 'get_tag', 'list_projects') OR tool = ANY($1)) GROUP BY 1, 2`, [ANSWER_TOOLS])).rows) {
    if (r.tool === "open") opened.push(r.member_id); else answered.push([r.member_id, r.first.toISOString()]);
  }
  return { verified, opened, scheduled, answered, active };
}

export async function onboardingFunnel(global: Reader, facts: RegionFacts[], o: { since?: Date; now?: Date } = {}) {
  const members = (await global.query<{ id: string; email: string; created_at: Date; projects: string[] | null; signed_in: boolean; client: string | null }>(
    `SELECT m.id, m.email, m.created_at,
            array_agg(DISTINCT pr.project_id) FILTER (WHERE pr.project_id IS NOT NULL) AS projects,
            EXISTS (SELECT 1 FROM oauth_token t WHERE t.member_id = m.id) OR EXISTS (SELECT 1 FROM member_client c WHERE c.member_id = m.id)
              OR EXISTS (SELECT 1 FROM agent_key k WHERE k.member_id = m.id AND k.last_used_at IS NOT NULL) AS signed_in,
            (SELECT client FROM member_client c WHERE c.member_id = m.id ORDER BY last_seen DESC LIMIT 1) AS client
     FROM member m LEFT JOIN project_role pr ON pr.member_id = m.id
     WHERE m.created_at >= $1 GROUP BY m.id ORDER BY m.created_at`, [o.since ?? new Date(0)])).rows;
  const verified = new Map<string, Date>(), opened = new Set<string>(), answered = new Map<string, Date>(), scheduled = new Set<string>(),
    scheduledAt = new Map<string, Date>(), active = new Map<string, number>();
  const first = (m: Map<string, Date>, id: string, at: string) => { const d = new Date(at); if (!m.has(id) || m.get(id)! > d) m.set(id, d); };
  // [id, at] pairs only: while a deploy rolls, a regional API one version behind still sends bare ids and no `active`
  const pairs = <T>(xs: unknown): [string, T][] => Array.isArray(xs) ? xs.filter((x): x is [string, T] => Array.isArray(x)) : [];
  for (const f of facts) {
    for (const [id, at] of pairs<string>(f.verified)) first(verified, id, at);
    for (const [id, at] of pairs<string | null>(f.scheduled)) { scheduled.add(id); if (at) first(scheduledAt, id, at); }
    for (const id of f.opened) opened.add(id);
    for (const [id, at] of f.answered) first(answered, id, at);
    for (const [week, n] of pairs<number>(f.active)) active.set(week, (active.get(week) ?? 0) + n); // a project lives in one region
  }
  const people: MemberProgress[] = members.map(m => {
    const has = !!m.projects?.length, tag = !!m.projects?.some(p => verified.has(p));
    const firstAnswer = answered.get(m.id);
    const step: Step = scheduled.has(m.id) ? "first_schedule" : firstAnswer ? "agent_answered" : opened.has(m.id) ? "agent_opened_project" : m.signed_in ? "agent_signed_in" : tag ? "tag_found" : has ? "has_project" : "signed_up";
    return { memberId: m.id, email: m.email, since: m.created_at.toISOString(), step, client: m.client, answeredAfterHours: firstAnswer ? hoursBetween(m.created_at, firstAnswer) : null };
  });
  // how many reached each step or further; the agent may answer before the tag is found, so agent steps don't need it
  const reached = (s: Step) => people.filter(p => STEPS.indexOf(p.step) >= STEPS.indexOf(s)).length;
  return {
    members: people.length,
    steps: STEPS.map(s => ({ step: s, reached: reached(s), stuck_here: people.filter(p => p.step === s).length })),
    median_hours_to_first_answer: median(people.map(p => p.answeredAfterHours)),
    clients: Object.entries(people.reduce<Record<string, number>>((a, p) => { if (p.client) a[p.client] = (a[p.client] ?? 0) + 1; return a; }, {})).map(([client, n]) => ({ client, members: n })),
    people,
    weeks: growthWeeks({ members: members.map(m => ({ id: m.id, since: m.created_at, projects: m.projects ?? [] })), verified, answered, scheduled: scheduledAt, active }, o.now ?? new Date()),
  };
}

const hoursBetween = (from: Date, to: Date) => Math.round((to.getTime() - from.getTime()) / 36e5 * 10) / 10;
/** The middle value (the upper one of two), or null with none. */
const median = (xs: (number | null)[]) => {
  const s = xs.filter((x): x is number => x !== null).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : null;
};
const DAY = 864e5;
/** The Monday (UTC, YYYY-MM-DD) of the week a moment falls in. */
const weekOf = (t: Date) => new Date(Math.floor(t.getTime() / DAY) * DAY - ((t.getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10);

export interface GrowthWeek {
  /** Monday, UTC. */
  week: string;
  /** Whether the week's newest account has had its 7 days: until then `activated` is "so far". */
  complete: boolean;
  new: number;
  activated: number;
  median_hours_to_first_answer: number | null;
  answered_in_24h: number;
  median_hours_to_first_schedule: number | null;
  active_projects: number;
}
/**
 * The owner's four numbers by week (checklist H2), the last `n` weeks, newest first: new accounts; how many of them were
 * activated (a project of theirs had the tag found and their agent answered, both within 7 days of signing up); the time
 * to the first finding (D5: the agent's first answer, and the first scheduled skill run); and the projects whose agent
 * called that week. A cohort is the week the account was made in.
 */
export function growthWeeks(i: { members: { id: string; since: Date; projects: string[] }[]; verified: Map<string, Date>; answered: Map<string, Date>; scheduled: Map<string, Date>; active: Map<string, number> }, now: Date, n = 8): GrowthWeek[] {
  const thisWeek = new Date(weekOf(now)).getTime();
  return Array.from({ length: n }, (_, k) => {
    const week = new Date(thisWeek - k * 7 * DAY).toISOString().slice(0, 10);
    const cohort = i.members.filter(m => weekOf(m.since) === week);
    const within = (m: { since: Date }, at: Date | undefined, days: number) => !!at && at.getTime() <= m.since.getTime() + days * DAY;
    const answerHours = cohort.map(m => { const a = i.answered.get(m.id); return a ? hoursBetween(m.since, a) : null; });
    return {
      week,
      complete: thisWeek - k * 7 * DAY + 14 * DAY <= now.getTime(),
      new: cohort.length,
      activated: cohort.filter(m => within(m, i.answered.get(m.id), 7) && m.projects.some(p => within(m, i.verified.get(p), 7))).length,
      median_hours_to_first_answer: median(answerHours),
      answered_in_24h: answerHours.filter(h => h !== null && h <= 24).length,
      median_hours_to_first_schedule: median(cohort.map(m => { const s = i.scheduled.get(m.id); return s ? hoursBetween(m.since, s) : null; })),
      active_projects: i.active.get(week) ?? 0,
    };
  });
}
