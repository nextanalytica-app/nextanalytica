/**
 * The Skills window's API (BACKLOG E9.3, E9.6; DATA-ARCHITECTURE §7.12 Skills, §7.14 When skills run, A32). Skills are
 * personal: a member switches a skill on for themselves, writes their own, copies a teammate's (never edits it), and
 * gives each one their own schedule. Anyone on the project may do all of it for themselves (`own_skills`).
 */
import { builtinSkill, BUILTIN_SKILLS, checkSkill, describeCron, composeSkillMd, parseSkillMd, SkillError, slugOf } from "@nextanalytica/core/skills";
import { uuidv7 } from "@nextanalytica/db/ids";
import { scheduleOf, skillById, skillsOf, syncBuiltinSkills, bodyOf, type SkillRow } from "@nextanalytica/db/skills";
import type { Db } from "@nextanalytica/db/scope";
import type { ApiScheduledSkills } from "./ee.ts";
import { no, type Projects } from "./projects.ts";

const ID = /^[0-9a-f-]{36}$/i;

export class Skills {
  /** `switchedOn`: what ee/ adds, in the switch's own transaction, when a skill is newly on for a member. */
  constructor(readonly projects: Projects, readonly o: { switchedOn?: ApiScheduledSkills["switchedOn"] } = {}) {}

  async at(memberId: string, projectId: string) {
    const a = await this.projects.access(memberId, projectId);
    const db = this.projects.db(a.region, projectId);
    return { a, db };
  }

  private names = async (ids: string[]) => {
    if (!ids.length) return new Map<string, string>();
    const r = await this.projects.o.global.query<{ id: string; name: string }>("SELECT id, coalesce(nullif(name, ''), email) AS name FROM member WHERE id = ANY($1)", [ids]);
    return new Map(r.rows.map(x => [x.id, x.name]));
  };

  /** Yours, Your team uses, Add more. Opening it brings the built-in skills in step with our code. */
  async list(memberId: string, projectId: string) {
    const { db } = await this.at(memberId, projectId);
    await syncBuiltinSkills(db, projectId);
    return skillsOf(db, projectId, memberId, this.names);
  }

  async row(db: Db, projectId: string, skillId: string): Promise<SkillRow> {
    if (!ID.test(skillId)) no(404, "No such skill.");
    return (await skillById(db, projectId, skillId)) ?? no(404, "No such skill.");
  }

  /** A skill's page: its SKILL.md, who wrote it, and this member's own switch and schedule. */
  async get(memberId: string, projectId: string, skillId: string) {
    const { db } = await this.at(memberId, projectId);
    const s = await this.row(db, projectId, skillId);
    const on = !!(await db.query("SELECT 1 FROM skill_on WHERE project_id = $1 AND member_id = $2 AND skill_id = $3", [projectId, memberId, skillId])).rowCount;
    const b = s.origin === "builtin" ? builtinSkill(s.slug) : undefined;
    const author = s.owner_id ? (await this.names([s.owner_id])).get(s.owner_id) ?? "A former member" : null;
    return {
      id: s.id, slug: s.slug, origin: s.origin, md: s.md, body: bodyOf(s.md), version: s.version,
      author: s.owner_id ? { id: s.owner_id, name: author } : null,
      editable: s.owner_id === memberId && s.origin === "member",
      on, schedule: await scheduleOf(db, projectId, memberId, skillId),
      default_schedule: b?.schedule ? describeCron(b.schedule) : null, default_cron: b?.schedule ?? null, check_rule: s.check_rule, needs: b?.needs ?? null, copied_from: s.copied_from,
    };
  }

  /** Write your own: the three fields, or a whole SKILL.md. It is on for its author at once. */
  async write(memberId: string, projectId: string, input: { name?: unknown; description?: unknown; instructions?: unknown; md?: unknown }) {
    const { db } = await this.at(memberId, projectId);
    const s = this.fields(input);
    const id = uuidv7();
    await db.tx(async t => {
      await this.free(t, projectId, memberId, s.name);
      await t.query("INSERT INTO skill (id, project_id, slug, origin, owner_id, md) VALUES ($1, $2, $3, 'member', $4, $5)", [id, projectId, s.name, memberId, composeSkillMd(s)]);
      await t.query("INSERT INTO skill_on (project_id, member_id, skill_id) VALUES ($1, $2, $3)", [projectId, memberId, id]);
    });
    return this.get(memberId, projectId, id);
  }

  /** Edit your own skill. A teammate's copy of it doesn't change (§7.15). */
  async edit(memberId: string, projectId: string, skillId: string, input: { name?: unknown; description?: unknown; instructions?: unknown; md?: unknown }) {
    const { db } = await this.at(memberId, projectId);
    const old = await this.row(db, projectId, skillId);
    if (old.owner_id !== memberId || old.origin !== "member") no(403, old.origin === "builtin" ? "Built-in skills are ours and can't be edited. Write your own instead." : "This is a teammate's skill. Copy it to change your own copy.");
    const s = this.fields(input);
    await db.tx(async t => {
      if (s.name !== old.slug) await this.free(t, projectId, memberId, s.name);
      await t.query("UPDATE skill SET slug = $3, md = $4, version = version + 1 WHERE project_id = $1 AND id = $2", [projectId, skillId, s.name, composeSkillMd(s)]);
    });
    return this.get(memberId, projectId, skillId);
  }

  /** Copy a teammate's skill: your own copy, on for you, with your own schedule. A built-in is switched on instead. */
  async copy(memberId: string, projectId: string, skillId: string) {
    const { db } = await this.at(memberId, projectId);
    const src = await this.row(db, projectId, skillId);
    if (src.origin === "builtin") no(409, "Built-in skills aren't copied: switch it on for yourself.");
    if (src.owner_id === memberId) no(409, "This skill is already yours.");
    const id = uuidv7();
    await db.tx(async t => {
      await this.free(t, projectId, memberId, src.slug);
      await t.query("INSERT INTO skill (id, project_id, slug, origin, owner_id, copied_from, version, md, check_rule) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        [id, projectId, src.slug, src.origin, memberId, src.id, src.version, src.md, src.check_rule]);
      await t.query("INSERT INTO skill_on (project_id, member_id, skill_id) VALUES ($1, $2, $3)", [projectId, memberId, id]);
    });
    return this.get(memberId, projectId, id);
  }

  /**
   * Switch a skill on or off for yourself: a built-in, or your own. On, a built-in gets its usual schedule (in ee/); off,
   * your schedule for it goes too.
   */
  async setOn(memberId: string, projectId: string, skillId: string, on: unknown) {
    if (typeof on !== "boolean") no(400, "Say on: true or false.");
    const { db } = await this.at(memberId, projectId);
    const s = await this.row(db, projectId, skillId);
    if (s.origin !== "builtin" && s.owner_id !== memberId) no(403, "This is a teammate's skill. Copy it to use it.");
    await db.tx(async t => {
      if (!on) {
        await t.query("DELETE FROM skill_schedule WHERE project_id = $1 AND member_id = $2 AND skill_id = $3", [projectId, memberId, skillId]);
        await t.query("DELETE FROM skill_on WHERE project_id = $1 AND member_id = $2 AND skill_id = $3", [projectId, memberId, skillId]);
        return;
      }
      const added = await t.query("INSERT INTO skill_on (project_id, member_id, skill_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [projectId, memberId, skillId]);
      if (added.rowCount) await this.o.switchedOn?.(t, { projectId, memberId, skill: s });
    });
    return this.get(memberId, projectId, skillId);
  }

  /** The three fields (name, when to use it, instructions) or a whole SKILL.md, checked. */
  private fields(input: { name?: unknown; description?: unknown; instructions?: unknown; md?: unknown }) {
    try {
      if (typeof input.md === "string") return parseSkillMd(input.md);
      const name = slugOf(String(input.name ?? ""));
      if (!name) no(400, "Give the skill a name.");
      return checkSkill({ name, description: String(input.description ?? ""), body: String(input.instructions ?? "") });
    } catch (e) { if (e instanceof SkillError) no(400, e.message); throw e; }
  }

  /** A name this member can use: not a built-in's, and not one of their own skills already. */
  private async free(db: Pick<Db, "query">, projectId: string, memberId: string, slug: string) {
    if (BUILTIN_SKILLS.some(b => b.slug === slug)) no(409, `${slug} is a built-in skill's name. Pick another.`);
    const taken = await db.query("SELECT 1 FROM skill WHERE project_id = $1 AND owner_id = $2 AND slug = $3", [projectId, memberId, slug]);
    if (taken.rowCount) no(409, `You already have a skill named ${slug}.`);
  }
}
