/**
 * The idea cards (BACKLOG E12; IDEAS.md, A38). The catalogue lives in `@nextanalytica/core/ideas` and is drawn by the
 * web app; here are the ideas a member's own agent left (`suggest_ideas`), each seen only by that member, gone after
 * 14 days or once copied, and the count of which ideas get used.
 */
import { no, type Projects } from "./projects.ts";

const ID = /^[a-z0-9-]{1,40}$/i;

export class Ideas {
  constructor(readonly projects: Projects) {}

  /** This member's agent's ideas for the project: not copied yet, at most 14 days old. */
  async mine(memberId: string, projectId: string) {
    const a = await this.projects.access(memberId, projectId);
    const r = await this.projects.db(a.region, projectId).query<{ id: string; kind: string; title: string; sub: string | null; thumb: string | null; conditions: { when?: string | null } | null; message: string }>(
      `SELECT id, kind, title, sub, thumb, conditions, message FROM idea
       WHERE project_id = $1 AND member_id = $2 AND copied_at IS NULL AND created_at > now() - interval '14 days' ORDER BY created_at`, [projectId, memberId]);
    return { agent: r.rows.map(x => ({ id: x.id, kind: x.kind, q: x.title, sub: x.sub ?? "", thumb: x.thumb ?? "doc", when: x.conditions?.when ?? null, prompt: x.message })) };
  }

  /** A card was used (opened or copied): counted by id in the audit log; an agent's idea, once copied, goes. */
  async used(memberId: string, projectId: string, ideaId: string) {
    if (!ID.test(ideaId)) no(404, "No such idea.");
    const a = await this.projects.access(memberId, projectId);
    if (/^[0-9a-f-]{36}$/i.test(ideaId))
      await this.projects.db(a.region, projectId).query("UPDATE idea SET copied_at = now() WHERE project_id = $1 AND member_id = $2 AND id = $3", [projectId, memberId, ideaId]);
  }
}
