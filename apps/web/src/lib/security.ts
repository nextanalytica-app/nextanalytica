/**
 * The Security screen's data (agentic steering, spec 2026-11-20): `GET /api/projects/:id/security` and what each
 * incident card and rule row shows. Kept apart from the screen so the words are tested without a browser.
 */
import type { RuleState, Violation } from "@nextanalytica/core/steering";

/**
 * `own`: the viewer's own agent. They may release or revoke it (`canRelease`) only when no other owner or admin is on a
 * project where it was steered.
 */
export interface SecurityIncident {
  id: string; violation: string; reason: string; client: string | null; version: string | null;
  member: { id: string; email: string }; own: boolean; openedAt: string; closedAt: string | null; outcome: "released" | "revoked" | null; canRelease: boolean; canRevoke: boolean;
  snapshot: { at: string; tool: string; project: string | null; result: string }[];
}
/** `fixed`: a green rule, always on (a read-only connection, a person's role); shown, never switched. */
export interface SecurityRule { rule: Violation; reason: string; lane: "green" | "yellow"; fixed: boolean; state: RuleState; set: boolean; since: string | null }
/** An agent waiting for a yes (spec §4): `ask` is what it wants, in fixed words; `canAnswer` for owners and admins. */
export interface SecurityApproval {
  id: string; violation: Violation; ask: string; tool: string; client: string | null; version: string | null;
  member: { id: string; email: string; name: string | null }; askedAt: string; expiresAt: string; canAnswer: boolean;
}
export interface SecurityView { canManage: boolean; approvals: SecurityApproval[]; incidents: SecurityIncident[]; rules: SecurityRule[] }

type IncidentAction = "release15" | "release" | "revoke";
type ApprovalAction = "allow" | "freeze";
export const APPROVAL_LABEL: Record<ApprovalAction, string> = { allow: "Allow for 15 minutes", freeze: "Freeze this agent" };
/** What each rule does when it fires, in the person's words: nothing, a note in the record, or the agent stopped. */
export const STATE_LABEL: Record<RuleState, string> = { off: "Off", shadow: "Note it", enforce: "Stop it" };
export const STATES: readonly RuleState[] = ["off", "shadow", "enforce"];

/**
 * Each rule on the screen, in plain words: a short name and one line on what sets it off. RULES' reason is what the
 * agent is told; this is what the person reads.
 */
const RULE_NAME: Record<Violation, string> = {
  WRITE_ON_READ: "Read-only agents can't change anything",
  ROLE_DENIED: "Agents can't do more than their person",
  BULK_PEOPLE_READ: "Looking up many visitors one by one",
  PEOPLE_SWEEP: "Narrowing a filter down to single people",
  REPEAT_LOOP: "An agent stuck in a loop",
  ARGUMENT_ANOMALY: "Hidden instructions in a request",
  TAINTED_EGRESS: "Acting after reading outside text",
  TAINTED_WRITE: "Changing the project after reading outside text",
};
const RULE_LINE: Record<Violation, string> = {
  WRITE_ON_READ: "An agent with a read-only key tries to change something.",
  ROLE_DENIED: "An agent tries something its person's role doesn't allow.",
  BULK_PEOPLE_READ: "More than 200 visitors an hour, one at a time.",
  PEOPLE_SWEEP: "The same filter changed again and again until it points at one person.",
  REPEAT_LOOP: "The same request more than 5 times in 2 minutes.",
  ARGUMENT_ANOMALY: "A request carries hidden characters, encoded text or orders for the server.",
  TAINTED_EGRESS: "After reading page titles or other outside text, an agent wants to act in a connected tool.",
  TAINTED_WRITE: "After reading page titles or other outside text, an agent wants to change something in the project.",
};

const RESULT: Record<string, string> = { ok: "Answered", error: "Error", refused: "Refused", steered: "Steered", frozen: "Frozen", awaiting: "Waiting for a yes" };
const time = (iso: string) => new Date(iso).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function incidentCard(i: SecurityIncident) {
  return {
    title: i.reason,
    who: [i.member.email, [i.client, i.version].filter(Boolean).join(" ")].filter(Boolean).join(", "),
    when: new Date(i.openedAt).toLocaleString("en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }),
    status: i.closedAt ? (i.outcome === "revoked" ? "Revoked" : "Released") : "Frozen",
    rows: i.snapshot.map(s => ({ time: time(s.at), tool: s.tool, project: s.project ?? "No project", result: RESULT[s.result] ?? s.result })),
    actions: (i.closedAt ? [] : [...(i.canRelease ? ["release15", "release"] : []), ...(i.canRevoke ? ["revoke"] : [])]) as IncidentAction[],
    note: i.closedAt || !i.own ? null
      : i.canRelease ? "Your own agent. No other owner or admin can release it, so you can, after you read its calls."
      : "Your own agent. An owner or admin of the project releases it, not you. You can revoke it.",
  };
}

/** What a release or revoke sends: your own agent's needs your confirmation in the API too, not only on this screen. */
export function actionBody(i: SecurityIncident, action: IncidentAction): Record<string, unknown> {
  return { ...(action === "release15" ? { minutes: 15 } : {}), ...(i.own ? { confirm: true } : {}) };
}

/** The question before releasing your own agent: no one else looked at it. Null when someone else releases. */
export function releaseQuestion(i: SecurityIncident, action: "release15" | "release") {
  if (!i.own) return null;
  return {
    title: action === "release15" ? "Release your own agent for 15 minutes?" : "Release your own agent?",
    body: "No one else can look at what it did, so check its calls first. If it read or changed something you didn't ask for, revoke it instead and connect again.",
  };
}

/** The question before Revoke: it ends another person's key or sign-in at once. */
export function revokeQuestion(i: SecurityIncident) {
  const client = [i.client, i.version].filter(Boolean).join(" ");
  return {
    title: `Revoke ${i.member.email}'s agent?`,
    body: `${client ? `Their ${client} connection` : "Their agent's connection"} stops working at once, on every project, and can't be undone: they connect again to go on. Release instead if the agent was only confused.`,
  };
}

export function ruleRow(r: SecurityRule, canManage: boolean) {
  return { name: RULE_NAME[r.rule] ?? r.rule, reason: RULE_LINE[r.rule] ?? r.reason, label: r.fixed ? "Always on" : STATE_LABEL[r.state], disabled: r.fixed || !canManage };
}

export function approvalCard(a: SecurityApproval) {
  return {
    title: `${a.member.name || a.member.email}'s agent${a.client ? ` (${a.client})` : ""} wants to ${a.ask}.`,
    when: `Asked ${time(a.askedAt)}, lapses at ${time(a.expiresAt)}`,
    actions: (a.canAnswer ? ["allow", "freeze"] : []) as ApprovalAction[],
  };
}
