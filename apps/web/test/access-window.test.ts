/** The Access window's words (lib/access-window.ts): what needs you, the role menus, an agent's calls, the confirm pages. */
process.env.TZ = "UTC"; // times are in the viewer's time zone: pin it so the words are the same on every machine
import { describe, expect, it } from "vitest";
import type { People } from "../src/lib/api.ts";
import type { SecurityApproval, SecurityIncident, SecurityRule, SecurityView } from "../src/lib/security.ts";
import { typedOk } from "../src/ui/win.tsx";
import { agentConfirm, asks, callName, callRows, incidentLead, incidentTitle, needsYou, ownNote, peopleConfirm, requestLead, requestTitle, roleOptions, ruleLists, when } from "../src/lib/access-window.ts";

const now = new Date("2026-11-27T14:10:00.000Z");
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const approval = (n: number, o: Partial<SecurityApproval> = {}): SecurityApproval => ({
  id: U(n), violation: "TAINTED_EGRESS", ask: "run refund on Stripe after reading text from outside your team", tool: "call_connector",
  client: "Claude Code", version: "2.0.1", member: { id: "m2", email: "olena@example.com", name: "Olena" },
  askedAt: "2026-11-27T14:05:00.000Z", expiresAt: "2026-11-27T14:20:00.000Z", canAnswer: true, ...o,
});
const incident = (n: number, o: Partial<SecurityIncident> = {}): SecurityIncident => ({
  id: U(100 + n), violation: "BULK_PEOPLE_READ", reason: "Reading people one by one is limited to 200 people an hour on this connection.",
  client: "Claude Code", version: "2.0.1", member: { id: "m2", email: "olena@example.com" }, own: false,
  openedAt: "2026-11-27T14:02:00.000Z", closedAt: null, outcome: null, canRelease: true, canRevoke: true, snapshot: [], ...o,
});
const view = (o: Partial<SecurityView> = {}): SecurityView => ({ canManage: true, approvals: [], incidents: [], rules: [], ...o });

describe("asks: what needs you", () => {
  it("nothing waiting, or not loaded yet: nothing", () => {
    expect(asks(view(), now)).toEqual([]);
    expect(asks(undefined, now)).toEqual([]);
  });
  it("a request: its short title, answered by when it lapses, in the viewer's time zone", () =>
    expect(asks(view({ approvals: [approval(1)] }), now)).toEqual([
      { id: U(1), title: "Run refund on Stripe", value: "Answer by 14:20", to: `access/request:${U(1)}`, you: true },
    ]));
  it("a stopped agent: what it did, answered anytime", () =>
    expect(asks(view({ incidents: [incident(1)] }), now)).toEqual([
      { id: U(101), title: "Looked up many visitors one by one", value: "Answer anytime", to: `access/incident:${U(101)}`, you: true },
    ]));
  it("requests first, then stopped agents; three, and All requests past three", () => {
    const a = asks(view({ approvals: [1, 2, 3, 4, 5].map(n => approval(n)), incidents: [1, 2, 3, 4, 5].map(n => incident(n)) }), now);
    expect(a.map(x => x.to)).toEqual([`access/request:${U(1)}`, `access/request:${U(2)}`, `access/request:${U(3)}`, "access/requests"]);
    expect(a[3]).toEqual({ id: "all", title: "All requests", value: "10", to: "access/requests", you: false });
  });
  it("with no limit, every one (the All requests page)", () =>
    expect(asks(view({ approvals: [1, 2].map(n => approval(n)), incidents: [1, 2, 3].map(n => incident(n)) }), now, Infinity)).toHaveLength(5));
  it("a lapsed request and a closed incident aren't waiting", () =>
    expect(asks(view({ approvals: [approval(1, { expiresAt: "2026-11-27T14:09:00.000Z" })], incidents: [incident(1, { closedAt: "2026-11-27T14:05:00.000Z", outcome: "released" })] }), now)).toEqual([]));
  it("a request that lapses tomorrow says the day", () =>
    expect(asks(view({ approvals: [approval(1, { expiresAt: "2026-11-28T00:05:00.000Z" })] }), now)[0]!.value).toBe("Answer by Nov 28, 00:05"));
  it("what you can't answer (your own agent, as a member) says that it waits, and isn't yours to answer (not orange)", () => {
    const a = asks(view({ canManage: false, approvals: [approval(1, { canAnswer: false })], incidents: [incident(1, { canRelease: false, canRevoke: false, own: true })] }), now);
    expect(a.map(x => x.value)).toEqual(["Waiting for a yes", "Stopped"]);
    expect(a.map(x => x.you)).toEqual([false, false]);
  });
});

describe("needsYou: the orange dot", () => {
  it("only for owners and admins, only while something waits", () => {
    expect(needsYou(view({ approvals: [approval(1)] }), now)).toBe(true);
    expect(needsYou(view(), now)).toBe(false);
    expect(needsYou(view({ canManage: false, approvals: [approval(1, { canAnswer: false })] }), now)).toBe(false);
    expect(needsYou(undefined, now)).toBe(false);
  });
});

describe("titles", () => {
  it.each([
    ["run refund on Stripe after reading text from outside your team", "Run refund on Stripe"],
    ["act through a connector after reading text from outside your team", "Act through a connector"],
    ["read more people after reading 240 in the last hour", "Read more people after reading 240 in the last hour"],
  ])("a request to %s reads %s", (ask, title) => expect(requestTitle(approval(1, { ask }))).toBe(title));
  it("a stopped agent in plain words, or the server's reason for a rule we don't know", () => {
    expect(incidentTitle(incident(1, { violation: "REPEAT_LOOP" }))).toBe("Repeated the same request again and again");
    expect(incidentTitle(incident(1, { violation: "TAINTED_WRITE" }))).toBe("Changed the project after reading outside text");
    expect(incidentTitle(incident(1, { violation: "SOMETHING_NEW", reason: "Frozen for review." }))).toBe("Frozen for review.");
  });
});

describe("ownNote: your own agent, in the window's verbs", () => {
  it("someone else's agent, or one already looked at: no note", () => {
    expect(ownNote(incident(1))).toBeNull();
    expect(ownNote(incident(1, { own: true, closedAt: "2026-11-27T14:05:00.000Z", outcome: "released" }))).toBeNull();
  });
  it("you may let it continue when nobody else can", () =>
    expect(ownNote(incident(1, { own: true }))).toBe("Your own agent. No other owner or admin can let it continue, so you can, after you read its calls."));
  it("otherwise someone else does; you may disconnect it if you can", () => {
    expect(ownNote(incident(1, { own: true, canRelease: false }))).toBe("Your own agent. An owner or admin of the project lets it continue, not you. You can disconnect it.");
    expect(ownNote(incident(1, { own: true, canRelease: false, canRevoke: false }))).toBe("Your own agent. An owner or admin of the project lets it continue or disconnects it.");
  });
});

describe("an agent's last calls", () => {
  it.each([["get_person", "Looked up a visitor"], ["find_people", "Searched visitors"], ["query", "Ran a report"], ["call_connector", "Used a connected tool"], ["act_with_connector", "Acted in a connected tool"], ["some_new_tool", "some_new_tool"]])(
    "%s reads %s", (tool, words) => expect(callName(tool)).toBe(words));
  it("newest first, each with its time and what came of it; a stop is orange", () =>
    expect(callRows([
      { at: "2026-11-27T13:52:00.000Z", tool: "find_people", project: "example.com", result: "ok" },
      { at: "2026-11-27T14:02:00.000Z", tool: "get_person", project: "example.com", result: "frozen" },
      { at: "2026-11-27T14:01:00.000Z", tool: "get_person", project: null, result: "steered" },
    ])).toEqual([
      { time: "14:02", what: "Looked up a visitor", result: "Stopped", tone: "stop" },
      { time: "14:01", what: "Looked up a visitor", result: "Stopped", tone: "stop" },
      { time: "13:52", what: "Searched visitors", result: "Answered" },
    ]));
  it("a call in another project says where", () =>
    expect(callRows([
      { at: "2026-11-27T14:02:00.000Z", tool: "get_person", project: "another project", result: "ok" },
      { at: "2026-11-27T14:01:00.000Z", tool: "get_person", project: "example.com", result: "ok" },
    ], "example.com").map(r => r.where)).toEqual(["another project", undefined]));
});

describe("the leads of a request and a stopped agent", () => {
  it("a request: who wants what, and why it asks", () => {
    expect(requestLead(approval(1))).toBe("Olena’s agent wants to run refund on Stripe. It asks first because it read text from outside your team in the last 30 minutes.");
    expect(requestLead(approval(1, { violation: "PEOPLE_SWEEP", ask: "go on reading people filter by filter", member: { id: "m2", email: "olena@example.com", name: null } })))
      .toBe("olena@example.com’s agent wants to go on reading people filter by filter. It asks first.");
    expect(requestLead(approval(1, { violation: "TAINTED_WRITE", ask: "run set_goal after reading text from outside your team", tool: "set_goal" })))
      .toBe("Olena’s agent wants to run set_goal. It asks first because it read text from outside your team in the last 30 minutes.");
  });
  it("a stopped agent: when, what, and the question; how it ended once someone looked", () => {
    expect(incidentLead(incident(1), now)).toBe("We stopped it at 14:02: it looked up many visitors one by one. Did olena@example.com ask for this?");
    expect(incidentLead(incident(1, { own: true, openedAt: "2026-11-24T09:00:00.000Z" }), now)).toBe("We stopped it on Nov 24 at 09:00: it looked up many visitors one by one. Did you ask for this?");
    expect(incidentLead(incident(1, { closedAt: "2026-11-27T14:05:00.000Z", outcome: "revoked" }), now)).toBe("We stopped it at 14:02: it looked up many visitors one by one. It was disconnected.");
    expect(incidentLead(incident(1, { closedAt: "2026-11-27T14:05:00.000Z", outcome: "released" }), now)).toBe("We stopped it at 14:02: it looked up many visitors one by one. It was let go on.");
  });
});

describe("when", () => {
  it("today, or the day", () => {
    expect(when("2026-11-27T14:05:00.000Z", now)).toBe("Today at 14:05");
    expect(when("2026-11-24T09:00:00.000Z", now)).toBe("Nov 24, 09:00");
  });
});

type Member = People["people"][number];
type Invite = People["invites"][number];
const person = (o: Partial<Member> = {}): Member => ({ memberId: U(7), email: "olena@example.com", name: "Olena", role: "member", since: "2026-11-01T00:00:00.000Z", me: false, ...o });
const invite = (o: Partial<Invite> = {}): Invite => ({ id: U(8), email: "dmytro@example.com", role: "admin", expiresAt: "2026-12-04T00:00:00.000Z", expired: false, ...o });

describe("roleOptions", () => {
  it("the owner, for someone else: the roles, Make owner and Remove (those two ask first)", () =>
    expect(roleOptions("owner", person())).toEqual([
      { value: "member", label: "Member" }, { value: "admin", label: "Admin" },
      { value: "owner", label: "Make owner", confirm: true }, { value: "remove", label: "Remove", confirm: true },
    ]));
  it("an admin, for someone else: the roles and Remove, not Make owner", () =>
    expect(roleOptions("admin", person({ role: "admin" }))).toEqual([
      { value: "member", label: "Member" }, { value: "admin", label: "Admin" }, { value: "remove", label: "Remove", confirm: true },
    ]));
  it("a member: no menu for anyone else (the role as text)", () => {
    expect(roleOptions("member", person())).toEqual([]);
    expect(roleOptions("member", invite())).toEqual([]);
  });
  it("nobody changes the owner's role from here", () => {
    expect(roleOptions("admin", person({ role: "owner" }))).toEqual([]);
    expect(roleOptions("owner", person({ role: "owner", me: true }))).toEqual([]);
  });
  it("an invite: its role, Resend invite and Cancel invite (that one asks first)", () =>
    expect(roleOptions("admin", invite())).toEqual([
      { value: "admin", label: "Admin" }, { value: "resend", label: "Resend invite" }, { value: "cancel-invite", label: "Cancel invite", confirm: true },
    ]));
  it("yourself: your role and Leave (asks first)", () => {
    expect(roleOptions("member", person({ me: true }))).toEqual([{ value: "member", label: "Member" }, { value: "leave", label: "Leave", confirm: true }]);
    expect(roleOptions("admin", person({ me: true, role: "admin" }))).toEqual([{ value: "admin", label: "Admin" }, { value: "leave", label: "Leave", confirm: true }]);
  });
});

describe("the confirm pages", () => {
  it("people: what happens, and a red button that names it", () => {
    expect(peopleConfirm("owner", "Olena", "example.com")).toEqual({ title: "Make Olena the owner", lead: "Olena becomes the owner, and you become an admin. Only the owner can delete the project.", verb: "Make Olena the owner" });
    expect(peopleConfirm("remove", "Olena", "example.com")).toEqual({ title: "Remove Olena", lead: "Olena and their agent lose access to this project at once. They can be invited again.", verb: "Remove Olena" });
    expect(peopleConfirm("cancel-invite", "dmytro@example.com", "example.com")).toEqual({ title: "Cancel the invite", lead: "dmytro@example.com can’t join with this invite anymore.", verb: "Cancel invite" });
    expect(peopleConfirm("leave", "You", "example.com").title).toBe("Leave example.com");
  });
  it("disconnecting: today's revoke words, in the window's verbs", () => {
    const c = agentConfirm("revoke", incident(1));
    expect(c.title).toBe("Disconnect olena@example.com’s agent");
    expect(c.lead).toBe("Their Claude Code 2.0.1 connection stops working at once, on every project, and can't be undone: they connect again to go on. Let it continue instead if the agent was only confused.");
    expect(c.verb).toBe("Disconnect it");
  });
  it("letting your own agent go on, and freezing one", () => {
    expect(agentConfirm("release", incident(1, { own: true })).verb).toBe("Let it continue");
    expect(agentConfirm("release15", incident(1, { own: true })).verb).toBe("Let it go on for 15 minutes");
    expect(agentConfirm("release", incident(1, { own: true })).lead).toMatch(/disconnect it instead/);
    expect(agentConfirm("freeze", approval(1))).toEqual({ title: "Freeze this agent", lead: "Olena’s agent stops on every project at once, and waits in Access until someone lets it continue or disconnects it.", verb: "Freeze this agent" });
  });
});

describe("ruleLists: What we stop", () => {
  const r = (rule: SecurityRule["rule"], lane: SecurityRule["lane"]): SecurityRule => ({ rule, reason: "x", lane, fixed: lane === "green", state: "shadow", set: false, since: null });
  it("the rules that stop an agent, in the prototype's words, and the two that always hold", () => {
    const l = ruleLists([r("WRITE_ON_READ", "green"), r("ROLE_DENIED", "green"), r("BULK_PEOPLE_READ", "yellow"), r("TAINTED_EGRESS", "yellow"), r("TAINTED_WRITE", "yellow")]);
    expect(l.stop.map(x => x.plain)).toEqual(["Looks up many visitors one by one", "Acts after reading a web page or email: it waits for your yes",
      "Changes your project after reading a web page or email: it waits for your yes"]);
    expect(l.always.map(x => x.plain)).toEqual(["Read-only keys can’t change anything", "An agent can’t do more than its person"]);
  });
});

describe("typedOk: Make owner's typed name", () => {
  it("loose: capitals and spaces around it pass, as today's Make owner did", () => {
    expect(typedOk("  Example.COM ", "example.com", true)).toBe(true);
    expect(typedOk("example.co", "example.com", true)).toBe(false);
  });
  it("otherwise exactly", () => {
    expect(typedOk("Example.com", "example.com")).toBe(false);
    expect(typedOk("example.com", "example.com")).toBe(true);
  });
});
