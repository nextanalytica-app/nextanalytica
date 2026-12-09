/**
 * Skills in a region's Postgres (BACKLOG E9.3, E9.4; DATA-ARCHITECTURE §7.12 Skills, §7.15): the built-in skills
 * kept in step with our code, and one member's view of a project's skills, shared by the App API (the Skills window)
 * and the MCP server (`list_skills`, `get_skill`, `get_context`).
 *
 * A member's view has three groups, as in the prototype's Skills window:
 * - yours: the skills they have on, and their own skills even when off;
 * - team: what teammates use that this member doesn't (a teammate's own skill, to copy; a built-in, to switch on);
 * - more: built-in skills nobody on the team has on.
 */
import { BUILTIN_SKILLS, builtinSkill, composeSkillMd, describeCron, parseSkillMd, skillName } from "@nextanalytica/core/skills";
import { uuidv7 } from "./ids.ts";
import type { Db } from "./scope.ts";

/** A scoped region (`scoped()`), or a pool for the jobs that work across projects. */
type Q = Pick<Db, "query">;

export interface SkillRow { id: string; slug: string; origin: "builtin" | "store" | "member"; owner_id: string | null; copied_from: string | null; version: number; md: string; check_rule: string | null }
export interface Schedule { cron: string; words: string; tz: string; next_run_at: string | null }
export interface SkillView {
  id: string; slug: string; name: string; description: string; origin: SkillRow["origin"];
  /** Who wrote it: a member's own skill or copy; null for a built-in. */
  author: { id: string; name: string } | null;
  on: boolean;
  schedule: Schedule | null;
  /** What a member gets when they switch a built-in on; null for "only when you ask". */
  default_schedule: string | null;
  check_rule: string | null;
  needs: string | null;
  copied_from: string | null;
}
export interface TeamSkill extends Omit<SkillView, "on" | "schedule"> {
  /** The teammates who have it on, with their schedule in words. */
  used_by: { id: string; name: string; schedule: string }[];
  /** For a teammate's own skill: whether this member already holds a copy of it. */
  copied: boolean;
}

/** Inserts the built-in skills a project doesn't have, and brings older texts up to our version. Returns how many changed. */
export async function syncBuiltinSkills(db: Q, projectId: string): Promise<number> {
  const have = new Map((await db.query<{ slug: string; version: number }>("SELECT slug, version FROM skill WHERE project_id = $1 AND origin = 'builtin'", [projectId])).rows.map(r => [r.slug, r.version]));
  let n = 0;
  for (const s of BUILTIN_SKILLS) {
    if ((have.get(s.slug) ?? 0) >= s.version) continue;
    await db.query(
      `INSERT INTO skill (id, project_id, slug, origin, owner_id, version, md, check_rule) VALUES ($1, $2, $3, 'builtin', NULL, $4, $5, $6)
       ON CONFLICT (project_id, owner_id, slug) DO UPDATE SET version = EXCLUDED.version, md = EXCLUDED.md, check_rule = EXCLUDED.check_rule`,
      [uuidv7(), projectId, s.slug, s.version, composeSkillMd({ name: s.slug, description: s.description, body: s.body }), s.check_rule]);
    n++;
  }
  return n;
}

const headOf = (md: string) => { try { const p = parseSkillMd(md); return { description: p.description, body: p.body }; } catch { return { description: "", body: md }; } };

type Joined = SkillRow & { member_id: string | null; cron: string | null; tz: string | null; sched_on: boolean | null; next_run_at: Date | null };

/** One member's Skills window. `names` turns member ids into names (they live in the global layer). */
export async function skillsOf(db: Q, projectId: string, memberId: string, names: (ids: string[]) => Promise<Map<string, string>>) {
  const skills = (await db.query<SkillRow>("SELECT id, slug, origin, owner_id, copied_from, version, md, check_rule FROM skill WHERE project_id = $1", [projectId])).rows;
  // who has what on, with their schedule
  const on = (await db.query<{ skill_id: string; member_id: string; cron: string | null; tz: string | null; sched_on: boolean | null; next_run_at: Date | null }>(
    `SELECT o.skill_id, o.member_id, sc.cron, sc.tz, sc."on" AS sched_on, sc.next_run_at FROM skill_on o
     LEFT JOIN skill_schedule sc ON sc.project_id = o.project_id AND sc.member_id = o.member_id AND sc.skill_id = o.skill_id
     WHERE o.project_id = $1`, [projectId])).rows;
  const who = await names([...new Set([...on.map(o => o.member_id), ...skills.map(s => s.owner_id).filter((x): x is string => !!x)])]);
  const nameOf = (id: string) => who.get(id) ?? "A former member";
  const schedOf = (o?: { cron: string | null; tz: string | null; sched_on: boolean | null; next_run_at: Date | null }): Schedule | null =>
    o?.cron && o.sched_on ? { cron: o.cron, words: describeCron(o.cron), tz: o.tz!, next_run_at: o.next_run_at?.toISOString() ?? null } : null;
  const view = (s: SkillRow): Omit<SkillView, "on" | "schedule"> => {
    const b = s.origin === "builtin" ? builtinSkill(s.slug) : undefined;
    return {
      id: s.id, slug: s.slug, name: skillName(s.slug), description: b?.description ?? headOf(s.md).description, origin: s.origin,
      author: s.owner_id ? { id: s.owner_id, name: nameOf(s.owner_id) } : null,
      default_schedule: b?.schedule ? describeCron(b.schedule) : null, check_rule: s.check_rule, needs: b?.needs ?? null, copied_from: s.copied_from,
    };
  };
  const order = (s: SkillRow) => { const i = BUILTIN_SKILLS.findIndex(b => b.slug === s.slug && s.origin === "builtin"); return i < 0 ? 100 : i; };
  const sorted = [...skills].sort((a, b) => order(a) - order(b) || a.slug.localeCompare(b.slug));

  const yours: SkillView[] = [], team: TeamSkill[] = [], more: Omit<SkillView, "on" | "schedule">[] = [];
  for (const s of sorted) {
    const mine = on.find(o => o.skill_id === s.id && o.member_id === memberId);
    const others = on.filter(o => o.skill_id === s.id && o.member_id !== memberId);
    if (mine || s.owner_id === memberId) { yours.push({ ...view(s), on: !!mine, schedule: schedOf(mine) }); continue; }
    if (s.origin === "builtin" && !others.length) { more.push(view(s)); continue; }
    if (s.origin === "builtin" || others.length || s.owner_id) {
      // a teammate's own skill shows even when its author has it off: it's there to copy
      team.push({ ...view(s), used_by: others.map(o => ({ id: o.member_id, name: nameOf(o.member_id), schedule: schedOf(o)?.words ?? "When they ask" })),
        copied: s.origin !== "builtin" && skills.some(c => c.copied_from === s.id && c.owner_id === memberId) });
    }
  }
  return { yours, team, more };
}

/** One skill with its body, as `get_skill` and the skill page show it. */
export async function skillById(db: Q, projectId: string, id: string) {
  return (await db.query<SkillRow>("SELECT id, slug, origin, owner_id, copied_from, version, md, check_rule FROM skill WHERE project_id = $1 AND id = $2", [projectId, id])).rows[0];
}

/**
 * The skill a member means by a slug: one they have on, then their own, then a built-in, then a teammate's when only
 * one teammate has a skill of that name.
 */
export async function skillBySlug(db: Q, projectId: string, memberId: string, slug: string): Promise<SkillRow | undefined> {
  const rows = (await db.query<Joined>(
    `SELECT s.id, s.slug, s.origin, s.owner_id, s.copied_from, s.version, s.md, s.check_rule, o.member_id
     FROM skill s LEFT JOIN skill_on o ON o.project_id = s.project_id AND o.skill_id = s.id AND o.member_id = $3
     WHERE s.project_id = $1 AND s.slug = $2`, [projectId, slug, memberId])).rows;
  return rows.find(r => r.member_id) ?? rows.find(r => r.owner_id === memberId) ?? rows.find(r => r.origin === "builtin")
    ?? (rows.length === 1 ? rows[0] : undefined);
}

/** The member's own schedule for a skill. */
export async function scheduleOf(db: Q, projectId: string, memberId: string, skillId: string): Promise<Schedule | null> {
  const r = (await db.query<{ cron: string; tz: string; on: boolean; next_run_at: Date | null }>(
    `SELECT cron, tz, "on", next_run_at FROM skill_schedule WHERE project_id = $1 AND member_id = $2 AND skill_id = $3`, [projectId, memberId, skillId])).rows[0];
  return r?.on ? { cron: r.cron, words: describeCron(r.cron), tz: r.tz, next_run_at: r.next_run_at?.toISOString() ?? null } : null;
}

export const bodyOf = (md: string) => headOf(md).body;
