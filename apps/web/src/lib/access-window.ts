/**
 * The Access window's words (screens/windows/Access.tsx), kept pure so they are tested without a page: what needs you
 * (requests and stopped agents, prototype `EVENTS`/`ask`), the role menu of each person, an agent's last calls in
 * plain words, the confirm pages and the rules of What we stop. Times are in the viewer's time zone.
 */
import type { People, Role } from "./api.ts";
import { revokeQuestion, type SecurityApproval, type SecurityIncident, type SecurityRule, type SecurityView } from "./security.ts";

/** "14:20", in the viewer's time zone. */
export const hm = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const md = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
/** "Today at 14:05", or "Nov 24, 09:00". */
export const when = (iso: string, now: Date) => sameDay(new Date(iso), now) ? `Today at ${hm(iso)}` : `${md(new Date(iso))}, ${hm(iso)}`;
/** "14:20" today, or "Nov 28, 00:05". */
export const by = (iso: string, now: Date) => sameDay(new Date(iso), now) ? hm(iso) : `${md(new Date(iso))}, ${hm(iso)}`;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A request in a few words: what the agent wants, without the why (that's on its page). */
export const requestTitle = (a: SecurityApproval) => cap(a.ask.replace(/ after reading text from outside your team$/, ""));

/** Who wants what, and why it asks first (prototype "Refund request"). */
export function requestLead(a: SecurityApproval) {
  const why = a.violation === "TAINTED_EGRESS" || a.violation === "TAINTED_WRITE" ? " because it read text from outside your team in the last 30 minutes" : "";
  return `${owner(a.member)}’s agent wants to ${requestTitle(a).replace(/^./, c => c.toLowerCase())}. It asks first${why}.`;
}

/** What a stopped agent did, in plain words; a rule we don't know reads as the server's reason. */
const DID: Record<string, string> = {
  WRITE_ON_READ: "Tried to change something with a read-only key",
  ROLE_DENIED: "Tried more than its person may",
  BULK_PEOPLE_READ: "Looked up many visitors one by one",
  PEOPLE_SWEEP: "Filtered down to single people",
  REPEAT_LOOP: "Repeated the same request again and again",
  ARGUMENT_ANOMALY: "Sent orders hidden in a request",
  TAINTED_EGRESS: "Acted after reading outside text",
  TAINTED_WRITE: "Changed the project after reading outside text",
};
export const incidentTitle = (i: SecurityIncident) => DID[i.violation] ?? i.reason;

/** When we stopped it, what it did, and the question (prototype "Olena’s agent"); once someone looked, how it ended. */
export function incidentLead(i: SecurityIncident, now: Date) {
  const at = sameDay(new Date(i.openedAt), now) ? `at ${hm(i.openedAt)}` : `on ${md(new Date(i.openedAt))} at ${hm(i.openedAt)}`;
  const did = DID[i.violation] ? DID[i.violation]!.replace(/^./, c => c.toLowerCase()) : null;
  const end = i.closedAt ? (i.outcome === "revoked" ? "It was disconnected." : "It was let go on.")
    : `Did ${i.own ? "you" : i.member.email} ask for this?`;
  return `We stopped it ${at}${did ? `: it ${did}.` : `. ${i.reason}`} ${end}`;
}

/** The note on your own stopped agent (today's, in the window's verbs); null for someone else's or a closed one. */
export function ownNote(i: SecurityIncident): string | null {
  if (i.closedAt || !i.own) return null;
  if (i.canRelease) return "Your own agent. No other owner or admin can let it continue, so you can, after you read its calls.";
  return i.canRevoke ? "Your own agent. An owner or admin of the project lets it continue, not you. You can disconnect it."
    : "Your own agent. An owner or admin of the project lets it continue or disconnects it.";
}

/** Whose agent: their name, or their email when we have no name. */
export const owner = (m: { email: string; name?: string | null }) => m.name || m.email;

const open = (sec: SecurityView, now: Date) => ({
  approvals: sec.approvals.filter(a => new Date(a.expiresAt) > now),
  incidents: sec.incidents.filter(i => !i.closedAt),
});

/** `you`: the viewer can answer it (an orange pin and value); not for what waits on someone else, or All requests. */
export interface Ask { id: string; title: string; value: string; to: string; you: boolean }

/**
 * What waits for a yes: requests first (answered by when they lapse), then stopped agents (anytime). `limit` of them,
 * three on the window, and an All requests row past that. What the viewer can't answer (their own agent, as a member)
 * says that it waits.
 */
export function asks(sec: SecurityView | undefined, now: Date, limit = 3): Ask[] {
  if (!sec) return [];
  const o = open(sec, now);
  const all: Ask[] = [
    ...o.approvals.map(a => ({ id: a.id, title: requestTitle(a), value: a.canAnswer ? `Answer by ${by(a.expiresAt, now)}` : "Waiting for a yes", to: `access/request:${a.id}`, you: a.canAnswer })),
    ...o.incidents.map(i => {
      const you = i.canRelease || i.canRevoke;
      return { id: i.id, title: incidentTitle(i), value: you ? "Answer anytime" : "Stopped", to: `access/incident:${i.id}`, you };
    }),
  ];
  if (all.length <= limit) return all;
  return [...all.slice(0, limit), { id: "all", title: "All requests", value: String(all.length), to: "access/requests", you: false }];
}

/** The orange dot on Access: an owner or admin has something to answer. */
export const needsYou = (sec: SecurityView | undefined, now: Date) => !!sec?.canManage && asks(sec, now).length > 0;

/** Each tool as what the agent did, in plain words; a tool we don't know keeps its name. */
const CALL: Record<string, string> = {
  get_person: "Looked up a visitor", find_people: "Searched visitors", get_timeline: "Read a visitor’s timeline", forget_person: "Deleted a visitor’s data",
  query: "Ran a report", get_dashboard: "Read the dashboard", get_live: "Read who’s on the site now", check_event: "Checked an event arrived", find_changes: "Looked for changes",
  describe_data: "Read what data there is", get_context: "Read the project’s context", list_insights: "Read insights", mark_insight: "Marked an insight",
  seo_queries: "Read search queries", seo_pages: "Read search pages", get_tag: "Read the tag",
  call_connector: "Used a connected tool", act_with_connector: "Acted in a connected tool", list_connectors: "Listed connected tools",
  remember: "Saved to memory", add_note: "Added a note", set_goal: "Set the goal", set_conversions: "Changed what counts as a conversion",
  save_cohort: "Saved a group of visitors", delete_cohort: "Deleted a group of visitors", link_campaign: "Linked a campaign",
  list_projects: "Listed projects", list_skills: "Listed skills", get_skill: "Read a skill", load_skill: "Read a skill",
};
export const callName = (tool: string) => CALL[tool] ?? tool;

const RESULT: Record<string, { result: string; tone?: "stop" }> = {
  ok: { result: "Answered" }, error: { result: "Error" }, awaiting: { result: "Waiting for a yes" },
  refused: { result: "Refused", tone: "stop" }, steered: { result: "Stopped", tone: "stop" }, frozen: { result: "Stopped", tone: "stop" },
};
/**
 * Its last calls, newest first: the time, what it did, what came of it (orange when it was stopped), and `where` when
 * the call was in a project other than `here`.
 */
export function callRows(snapshot: SecurityIncident["snapshot"], here?: string): { time: string; what: string; result: string; tone?: "stop"; where?: string }[] {
  return [...snapshot].sort((a, b) => b.at.localeCompare(a.at))
    .map(s => ({ time: hm(s.at), what: callName(s.tool), ...(RESULT[s.result] ?? { result: s.result }), ...(here && s.project && s.project !== here ? { where: s.project } : {}) }));
}

type Member = People["people"][number];
type Invite = People["invites"][number];
export type Someone = Member | Invite;
export const ROLE_NAME: Record<Role, string> = { owner: "Owner", admin: "Admin", member: "Member" };
export interface RoleOption { value: string; label: string; confirm?: boolean }

/**
 * The menu on a person's row. Owners and admins change roles and remove (the owner also hands the project over);
 * an invite is sent again or cancelled (an invite's role can't be changed: there's no call for it); you can leave,
 * unless you own it. Empty: the role shows as text. `confirm` options open a confirm page. The server checks again.
 */
export function roleOptions(viewer: Role, x: Someone): RoleOption[] {
  const manage = viewer !== "member";
  if (!("memberId" in x)) return manage
    ? [{ value: x.role, label: ROLE_NAME[x.role] }, { value: "resend", label: "Resend invite" }, { value: "cancel-invite", label: "Cancel invite", confirm: true }]
    : [];
  if (x.role === "owner") return [];
  if (x.me) return [{ value: x.role, label: ROLE_NAME[x.role] }, { value: "leave", label: "Leave", confirm: true }];
  if (!manage) return [];
  return [
    { value: "member", label: "Member" }, { value: "admin", label: "Admin" },
    ...(viewer === "owner" ? [{ value: "owner", label: "Make owner", confirm: true }] : []),
    { value: "remove", label: "Remove", confirm: true },
  ];
}

export type PeopleAction = "owner" | "remove" | "cancel-invite" | "leave";
export type AgentAction = "revoke" | "release" | "release15" | "freeze";
export interface ConfirmCopy { title: string; lead: string; verb: string }

/** The confirm page for a person (prototype `CONFIRM`): what happens, and the red button that names it. */
export function peopleConfirm(action: PeopleAction, name: string, project: string): ConfirmCopy {
  switch (action) {
    case "owner": return { title: `Make ${name} the owner`, lead: `${name} becomes the owner, and you become an admin. Only the owner can delete the project.`, verb: `Make ${name} the owner` };
    case "remove": return { title: `Remove ${name}`, lead: `${name} and their agent lose access to this project at once. They can be invited again.`, verb: `Remove ${name}` };
    case "cancel-invite": return { title: "Cancel the invite", lead: `${name} can’t join with this invite anymore.`, verb: "Cancel invite" };
    case "leave": return { title: `Leave ${project}`, lead: "You and your agent lose access to this project at once. An owner or admin can invite you again.", verb: `Leave ${project}` };
  }
}

const OWN_RELEASE = "No one else can look at what it did, so check its calls first. If it read or changed something you didn’t ask for, disconnect it instead and connect again.";

/**
 * The confirm page for an agent: disconnecting it (today's revoke words), letting your own agent go on (no one else
 * looked at it), freezing one that asked.
 */
export function agentConfirm(action: "revoke" | "release" | "release15", x: SecurityIncident): ConfirmCopy;
export function agentConfirm(action: "freeze", x: SecurityApproval): ConfirmCopy;
export function agentConfirm(action: AgentAction, x: SecurityIncident | SecurityApproval): ConfirmCopy {
  if (action === "freeze") return {
    title: "Freeze this agent", verb: "Freeze this agent",
    lead: `${owner(x.member)}’s agent stops on every project at once, and waits in Access until someone lets it continue or disconnects it.`,
  };
  if (action === "revoke") return {
    title: `Disconnect ${owner(x.member)}’s agent`, verb: "Disconnect it",
    lead: revokeQuestion(x as SecurityIncident).body.replace("Release instead", "Let it continue instead"),
  };
  return action === "release15"
    ? { title: "Let your agent go on for 15 minutes", lead: OWN_RELEASE, verb: "Let it go on for 15 minutes" }
    : { title: "Let your agent continue", lead: OWN_RELEASE, verb: "Let it continue" };
}

/** What we stop, in the prototype's words: the rules that stop an agent, and the two that always hold. */
const PLAIN: Record<string, string> = {
  BULK_PEOPLE_READ: "Looks up many visitors one by one",
  PEOPLE_SWEEP: "Filters down to a single person",
  REPEAT_LOOP: "Repeats the same request again and again",
  ARGUMENT_ANOMALY: "Sends orders hidden in a request",
  TAINTED_EGRESS: "Acts after reading a web page or email: it waits for your yes",
  TAINTED_WRITE: "Changes your project after reading a web page or email: it waits for your yes",
  WRITE_ON_READ: "Read-only keys can’t change anything",
  ROLE_DENIED: "An agent can’t do more than its person",
};
export function ruleLists(rules: SecurityRule[]) {
  const row = (r: SecurityRule) => ({ r, plain: PLAIN[r.rule] ?? r.reason });
  return { stop: rules.filter(r => !r.fixed).map(row), always: rules.filter(r => r.fixed).map(row) };
}
