/**
 * An agent's request for a person's yes (agentic steering spec 2026-11-20 §4): the MCP server asks, and this emails the
 * project's owners and admins once, within a minute. The email says what the agent wants in fixed words and counts
 * (approvalAsk), and where to answer; never an argument value or a hash. A request nobody answers lapses after 30
 * minutes and freezes nothing.
 */
import type pg from "pg";
import type { Mailer } from "@nextanalytica/auth";
import { can, type Role } from "@nextanalytica/core/policy";
import { approvalAsk, GRANT_MINUTES, type Violation } from "@nextanalytica/core/steering";
import { scrubText } from "@nextanalytica/platform/logger";

export interface ApprovalNoticeDeps { global: pg.Pool; mailer: Mailer; appUrl: string; now?: Date }

/**
 * Requests still waiting that nobody has heard about yet: one email to each owner and admin of the project. Each run
 * first claims its requests (notified_at, rows locked and skipped by a run at the same time), so every region's worker
 * can run it against the shared global database and a request is emailed once. A send that fails is logged for that
 * person and not tried again: a request lapses in 30 minutes, and the card on the Security screen stays.
 */
export async function sendApprovalNotices(d: ApprovalNoticeDeps) {
  const now = d.now ?? new Date();
  const due = (await d.global.query<{ id: string; project_id: string; violation: Violation; people: number; connector_name: string | null; action: string | null; tool: string; expires_at: Date; who: string; client: string | null; label: string }>(
    `WITH claimed AS (
       UPDATE steering_approval SET notified_at = $1
       WHERE id IN (SELECT id FROM steering_approval
                    WHERE notified_at IS NULL AND answered_at IS NULL AND expires_at > $1 AND asked_at <= $1
                    ORDER BY asked_at LIMIT 100 FOR UPDATE SKIP LOCKED)
       RETURNING id, connection_kind, connection_id, member_id, project_id, violation, people, connector_name, action, tool, asked_at, expires_at)
     SELECT a.id, a.project_id, a.violation, a.people, a.connector_name, a.action, a.tool, a.expires_at, coalesce(nullif(m.name, ''), m.email) AS who,
            (SELECT c.client FROM connection_client c WHERE c.connection_kind = a.connection_kind AND c.connection_id = a.connection_id
             ORDER BY c.first_seen DESC LIMIT 1) AS client,
            coalesce(r.domain, r.name, a.project_id::text) AS label
     FROM claimed a JOIN member m ON m.id = a.member_id JOIN project_registry r ON r.project_id = a.project_id
     ORDER BY a.asked_at`, [now])).rows;
  let emails = 0;
  for (const a of due) {
    // across members on purpose: the owners and admins, whoever they are (global 0029)
    const to = (await d.global.query<{ email: string; role: Role }>("SELECT email, role FROM na_project_admins($1)", [a.project_id])).rows
      .filter(r => can(r.role, "manage_agents"));
    const agent = `${a.who}'s agent${a.client ? ` (${a.client})` : ""}`;
    const text = `${agent} wants to ${approvalAsk(a.violation, { people: a.people, action: a.action, connector: a.connector_name, tool: a.tool })} on ${a.label}.\n\n` +
      `Allow it for ${GRANT_MINUTES} minutes, Refuse it or Freeze this agent: ${new URL(`/projects/${a.project_id}?w=access/request:${a.id}`, d.appUrl).href}\n\n` +
      `The request lapses at ${a.expires_at.toISOString().slice(11, 16)} UTC. If nobody answers, the agent doesn't do it and nothing is frozen.\n\n` +
      `You get this because you are an owner or admin of ${a.label}.`;
    for (const r of to) {
      try { await d.mailer.send(r.email, `${a.who}'s agent is waiting for your yes on ${a.label}`, text); emails++; }
      catch (e) { console.warn(JSON.stringify({ level: "warn", msg: "approval notice not sent", request: a.id, project: a.project_id, error: scrubText((e as Error).message) })); }
    }
  }
  return { emails, requests: due.length };
}
