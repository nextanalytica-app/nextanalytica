/**
 * Project knowledge (BACKLOG E9.1, E9.2; DATA-ARCHITECTURE §7.15 layers 2, 3 and 5; prototype `knowsPage`): what a
 * member's agent reads with every question. The team's instructions (owners and admins write them), each member's own
 * instructions (form only: language, length, tone), and the team's memory in three groups (anyone adds; owners and
 * admins forget).
 */
import { can } from "@nextanalytica/core/policy";
import { uuidv7 } from "@nextanalytica/db/ids";
import { no, type Projects } from "./projects.ts";

export const KNOWLEDGE_LIMITS = { instructions: 20_000, mine: 2_000, memory: 200, goal: 300 } as const;
const GROUPS = ["business", "decisions", "results"] as const;
type Group = typeof GROUPS[number];
const ID = /^[0-9a-f-]{36}$/i;

const text = (v: unknown, max: number, what: string) => {
  if (typeof v !== "string") no(400, `Send the ${what} as text.`);
  const t = (v as string).replace(/\r\n/g, "\n").trim();
  if (t.length > max) no(400, `Keep the ${what} under ${max.toLocaleString("en")} characters.`);
  return t;
};

export class Knowledge {
  constructor(readonly projects: Projects) {}

  private async at(memberId: string, projectId: string) {
    const a = await this.projects.access(memberId, projectId);
    return { a, db: this.projects.db(a.region, projectId) };
  }

  private names = async (ids: string[]) => {
    if (!ids.length) return new Map<string, string>();
    const r = await this.projects.o.global.query<{ id: string; name: string }>("SELECT id, coalesce(nullif(name, ''), email) AS name FROM member WHERE id = ANY($1)", [ids]);
    return new Map(r.rows.map(x => [x.id, x.name]));
  };

  /** The window: both instructions, then memory newest first, each note with who added it and how. */
  async get(memberId: string, projectId: string) {
    const { a, db } = await this.at(memberId, projectId);
    const [team, mine, memory, goal] = await Promise.all([
      db.query<{ body: string; updated_by: string | null; updated_at: Date }>("SELECT body, updated_by, updated_at FROM project_instructions WHERE project_id = $1", [projectId]),
      db.query<{ body: string }>("SELECT body FROM my_instructions WHERE project_id = $1 AND member_id = $2", [projectId, memberId]),
      db.query<{ id: string; grp: Group; body: string; origin: string; created_by: string; created_at: Date; valid_until: string | null }>(
        "SELECT id, grp, body, origin, created_by, created_at, to_char(valid_until, 'YYYY-MM-DD') AS valid_until FROM memory WHERE project_id = $1 ORDER BY created_at DESC LIMIT 500", [projectId]),
      db.query<{ body: string; by_date: string | null }>("SELECT body, to_char(by_date, 'YYYY-MM-DD') AS by_date FROM project_goal WHERE project_id = $1", [projectId]),
    ]);
    const who = await this.names([...new Set([...memory.rows.map(m => m.created_by), ...team.rows.map(t => t.updated_by).filter((x): x is string => !!x)])]);
    const by = (id: string) => id === memberId ? "you" : who.get(id) ?? "a former member";
    const from = (m: { origin: string; created_by: string }) =>
      m.origin === "agent" ? (m.created_by === memberId ? "By your agent" : `By ${by(m.created_by)}’s agent`)
        : m.origin === "declined_idea" ? `Not now, by ${by(m.created_by)}`
        : m.origin === "insight" ? "Measured result"
        : `Added by ${by(m.created_by)}`;
    const t = team.rows[0];
    return {
      instructions: { body: t?.body ?? "", updatedAt: t?.updated_at.toISOString() ?? null, updatedBy: t?.updated_by ? by(t.updated_by) : null, editable: can(a.role, "team_instructions") },
      mine: { body: mine.rows[0]?.body ?? "" },
      goal: goal.rows[0] ? { body: goal.rows[0].body, by: goal.rows[0].by_date } : null,
      memory: memory.rows.map(m => ({ id: m.id, grp: m.grp, body: m.body, from: from(m), at: m.created_at.toISOString(), validUntil: m.valid_until })),
      canForget: can(a.role, "delete_memory"),
      limits: KNOWLEDGE_LIMITS,
    };
  }

  /** The team's instructions (owners and admins). Empty text removes them. */
  async setInstructions(memberId: string, projectId: string, body: unknown) {
    const { a, db } = await this.at(memberId, projectId);
    if (!can(a.role, "team_instructions")) no(403, "Only the project's owners and admins can change the team's instructions.");
    const t = text(body, KNOWLEDGE_LIMITS.instructions, "instructions");
    if (!t) await db.query("DELETE FROM project_instructions WHERE project_id = $1", [projectId]);
    else await db.query(
      `INSERT INTO project_instructions (project_id, body, updated_by, updated_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (project_id) DO UPDATE SET body = EXCLUDED.body, updated_by = EXCLUDED.updated_by, updated_at = now()`, [projectId, t, memberId]);
    return this.get(memberId, projectId);
  }

  /**
   * The project's one main goal, as the agent's set_goal writes it: any member sets it; empty text removes it. `by` is its
   * date (YYYY-MM-DD): left out, the date the goal has stays; null clears it.
   */
  async setGoal(memberId: string, projectId: string, body: unknown, by?: unknown) {
    const { db } = await this.at(memberId, projectId);
    const t = text(body, KNOWLEDGE_LIMITS.goal, "goal");
    if (by !== undefined && by !== null && !(typeof by === "string" && /^\d{4}-\d{2}-\d{2}$/.test(by) && !Number.isNaN(Date.parse(by)))) no(400, "Send the date as YYYY-MM-DD.");
    if (!t) await db.query("DELETE FROM project_goal WHERE project_id = $1", [projectId]);
    else await db.query(
      `INSERT INTO project_goal (project_id, body, by_date, set_by, set_at) VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (project_id) DO UPDATE SET body = EXCLUDED.body, by_date = CASE WHEN $5 THEN EXCLUDED.by_date ELSE project_goal.by_date END, set_by = EXCLUDED.set_by, set_at = now()`,
      [projectId, t, by ?? null, memberId, by !== undefined]);
    return this.get(memberId, projectId);
  }

  /** Your own instructions, for your agent only. Empty text removes them. */
  async setMine(memberId: string, projectId: string, body: unknown) {
    const { db } = await this.at(memberId, projectId);
    const t = text(body, KNOWLEDGE_LIMITS.mine, "instructions");
    if (!t) await db.query("DELETE FROM my_instructions WHERE project_id = $1 AND member_id = $2", [projectId, memberId]);
    else await db.query(
      `INSERT INTO my_instructions (project_id, member_id, body) VALUES ($1, $2, $3)
       ON CONFLICT (project_id, member_id) DO UPDATE SET body = EXCLUDED.body`, [projectId, memberId, t]);
    return this.get(memberId, projectId);
  }

  /** Anyone on the project adds a fact about the business by hand. */
  async remember(memberId: string, projectId: string, body: unknown) {
    const { db } = await this.at(memberId, projectId);
    const t = text(body, KNOWLEDGE_LIMITS.memory, "note").replace(/\s+/g, " ");
    if (!t) no(400, "Write something to remember.");
    const id = uuidv7();
    await db.query("INSERT INTO memory (id, project_id, grp, body, origin, created_by) VALUES ($1, $2, 'business', $3, 'person', $4)", [id, projectId, t, memberId]);
    return { ...(await this.get(memberId, projectId)), id };
  }

  /** Owners and admins forget a note; the agent stops reading it with the next question. */
  async forget(memberId: string, projectId: string, memoryId: string) {
    const { a, db } = await this.at(memberId, projectId);
    if (!can(a.role, "delete_memory")) no(403, "Only the project's owners and admins can make the agent forget.");
    if (!ID.test(memoryId)) no(404, "No such note.");
    const r = await db.query("DELETE FROM memory WHERE project_id = $1 AND id = $2", [projectId, memoryId]);
    if (!r.rowCount) no(404, "No such note.");
    return this.get(memberId, projectId);
  }
}
