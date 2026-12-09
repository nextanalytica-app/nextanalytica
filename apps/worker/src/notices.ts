/**
 * The short emails (BACKLOG E10.6, E10.4; DATA-ARCHITECTURE §7.14, §8.2 email row, §5 Failover).
 *
 * - "Your agent found something on <project>" (its domain, else its name): for a new finding, to the skill's owner; for a new signal, to everyone
 *   with a skill on that uses its rule. No numbers, no titles: the agent tells them, through get_context. One email
 *   per person and project per pass, however many there are; nobody hears twice about the same insight, and nobody
 *   about one they have already seen or dismissed.
 * - The notice that a member's scheduled skills are paused, when their runner stops taking runs, is in ee/.
 */
import type pg from "pg";
import { scoped } from "@nextanalytica/db/scope";
import type { Mailer } from "@nextanalytica/auth";
import { scrubText } from "@nextanalytica/platform/logger";

export interface NoticeDeps { db: pg.Pool; global: pg.Pool; mailer: Mailer; appUrl: string; now?: Date }

export const nameOf = async (global: pg.Pool, ids: string[]) => new Map((await global.query<{ id: string; email: string; name: string }>(
  "SELECT id, email, coalesce(nullif(name, ''), email) AS name FROM member WHERE id = ANY($1)", [ids])).rows.map(r => [r.id, r]));

/** New insights from the last two days that someone should hear about and hasn't. */
export async function sendNotices(d: NoticeDeps) {
  const now = d.now ?? new Date();
  const due = (await d.db.query<{ insight_id: string; project_id: string; member_id: string; label: string }>(
    `SELECT i.id AS insight_id, i.project_id, m.member_id, COALESCE(p.domain, p.name) AS label FROM insight i
     JOIN project p ON p.id = i.project_id AND p.deleted_at IS NULL
     CROSS JOIN LATERAL (
       SELECT i.owner_id AS member_id WHERE i.kind = 'finding' AND i.owner_id IS NOT NULL
       UNION
       SELECT o.member_id FROM skill_on o JOIN skill k ON k.id = o.skill_id
       WHERE i.kind = 'signal' AND o.project_id = i.project_id AND k.check_rule = i.rule
     ) m
     WHERE i.status = 'open' AND i.first_seen_at > $1::timestamptz - interval '2 days'
       AND NOT EXISTS (SELECT 1 FROM insight_notice n WHERE n.insight_id = i.id AND n.member_id = m.member_id)
       AND NOT EXISTS (SELECT 1 FROM insight_state s WHERE s.insight_id = i.id AND s.member_id = m.member_id AND (s.seen_at IS NOT NULL OR s.dismissed_at IS NOT NULL))
     ORDER BY i.project_id, m.member_id`, [now])).rows;
  if (!due.length) return { emails: 0, insights: 0 };
  // still on the project (the global layer, scoped to these projects: global 0029), and their address
  const projects = [...new Set(due.map(x => x.project_id))];
  const on = new Set((await scoped(d.global, projects).query<{ k: string }>("SELECT project_id || ':' || member_id AS k FROM project_role WHERE project_id = ANY($1)",
    [projects])).rows.map(r => r.k));
  const who = await nameOf(d.global, [...new Set(due.map(x => x.member_id))]);
  const groups = new Map<string, typeof due>();
  for (const x of due) if (on.has(`${x.project_id}:${x.member_id}`) && who.has(x.member_id)) {
    const k = `${x.project_id}:${x.member_id}`; groups.set(k, [...(groups.get(k) ?? []), x]);
  }
  let emails = 0;
  for (const list of groups.values()) {
    const { project_id, member_id, label } = list[0]!;
    // At most once: claim the rows before the email, so a pass that overlaps this one (a job whose lease ran out still runs
    // to its end) finds them taken. A worker that dies between the claim and the send loses this email, by design; a send
    // that throws gives its rows back, so the next pass sends.
    const claimed = (await d.db.query<{ insight_id: string }>(
      `INSERT INTO insight_notice (insight_id, project_id, member_id, sent_at) SELECT unnest($1::uuid[]), $2, $3, $4 ON CONFLICT DO NOTHING RETURNING insight_id`,
      [list.map(x => x.insight_id), project_id, member_id, now])).rows.map(r => r.insight_id);
    if (!claimed.length) continue;
    try {
      await d.mailer.send(who.get(member_id)!.email, `Your agent found something on ${label}`,
        `Your agent found something on ${label}.\n\nAsk it: "What did you find on ${label}?"\n\nOr open the project: ${new URL(`/projects/${project_id}`, d.appUrl).href}\n\n` +
        `You get this because a skill of yours is on for ${label}. You can switch it off in Agent.`);
      emails++;
    } catch (e) {
      console.warn(JSON.stringify({ level: "warn", msg: "notice not sent", project: project_id, error: scrubText((e as Error).message) }));
      // a give-back that fails too is logged: the other groups still go
      await d.db.query("DELETE FROM insight_notice WHERE member_id = $1 AND insight_id = ANY($2::uuid[])", [member_id, claimed])
        .catch(g => console.warn(JSON.stringify({ level: "warn", msg: "notice rows not given back", project: project_id, insights: claimed.length, error: scrubText((g as Error).message) })));
      continue;
    }
  }
  return { emails, insights: due.length };
}
