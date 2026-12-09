/**
 * The owner's page (dash /admin): who signed up and when, and how far each person got. Only
 * for the addresses in ADMIN_EMAILS; for anyone else the routes don't exist (404). Read as the App API's own role: the
 * regional data through the same row-level security, with every project of the region named in the scope.
 */
import type pg from "pg";
import { scoped } from "@nextanalytica/db/scope";
import { onboardingFunnel, regionFacts, type RegionFacts } from "./funnel.ts";

export const adminEmails = (env: Record<string, string | undefined> = process.env) =>
  new Set((env.ADMIN_EMAILS ?? "").split(",").map(e => e.trim().toLowerCase()).filter(Boolean));

/** This server's regions' funnel facts, merged: each region read through row-level security, every project of it in scope. */
export async function regionFactsOf(global: pg.Pool, regions: Partial<Record<string, pg.Pool>>): Promise<RegionFacts> {
  const ids = (await global.query<{ region: string; project_id: string }>("SELECT region, project_id FROM project_registry")).rows;
  const all: RegionFacts = { verified: [], opened: [], scheduled: [], answered: [], active: [] };
  for (const [r, p] of Object.entries(regions)) {
    if (!p) continue;
    const f = await regionFacts(scoped(p, ids.filter(x => x.region === r).map(x => x.project_id)));
    for (const k of ["verified", "opened", "scheduled", "answered", "active"] as const) (all[k] as unknown[]).push(...f[k]);
  }
  return all;
}

/** On dash: each regional API's facts, asked with the owner's own cookie (the regional API checks it is the owner). */
export async function factsFromRegions(apis: Partial<Record<string, string>>, cookie: string, http: typeof fetch = fetch): Promise<RegionFacts[]> {
  return Promise.all(Object.values(apis).filter((u): u is string => !!u).map(async u => {
    const r = await http(new URL("/api/admin/region", u), { headers: { cookie }, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`${u}: the region's facts answered ${r.status}`);
    return (await r.json()) as RegionFacts;
  }));
}

export async function adminOverview(global: pg.Pool, facts: RegionFacts[], now = new Date()) {
  const ids = (await global.query<{ project_id: string }>("SELECT project_id FROM project_registry")).rows;
  // everyone's roles: the global layer too is read with every project in scope (project_role, global 0029)
  const funnel = await onboardingFunnel(scoped(global, ids.map(x => x.project_id)), facts, { now });
  const days = (await global.query<{ day: string; n: number }>(
    `SELECT to_char(d, 'YYYY-MM-DD') AS day, (SELECT count(*)::int FROM member m WHERE m.created_at >= d AND m.created_at < d + interval '1 day') AS n
     FROM generate_series(date_trunc('day', $1::timestamptz) - interval '29 days', date_trunc('day', $1::timestamptz), interval '1 day') d ORDER BY d`, [now])).rows;
  const week = days.slice(-7).reduce((a, d) => a + d.n, 0);
  return { members: funnel.members, newThisWeek: week, projects: ids.length, signups: days, funnel: funnel.steps,
    medianHoursToFirstAnswer: funnel.median_hours_to_first_answer, clients: funnel.clients, weeks: funnel.weeks,
    people: funnel.people.map(p => ({ email: p.email, since: p.since, step: p.step, client: p.client })).reverse() };
}

