/** The Security screen's rows (agentic steering): what an incident card and a rule row show. */
import { describe, expect, it } from "vitest";
import { actionBody, APPROVAL_LABEL, approvalCard, incidentCard, releaseQuestion, revokeQuestion, ruleRow, type SecurityApproval, type SecurityIncident, type SecurityRule } from "../src/lib/security.ts";

const incident = (o: Partial<SecurityIncident> = {}): SecurityIncident => ({
  id: "i1", violation: "BULK_PEOPLE_READ", reason: "Reading people one by one is limited to 200 people an hour on this connection.",
  client: "claude-code", version: "2.0.1", member: { id: "m1", email: "ann@x.io" }, own: false, openedAt: "2026-11-20T12:02:00.000Z",
  closedAt: null, outcome: null, canRelease: true, canRevoke: true,
  snapshot: [
    { at: "2026-11-20T12:00:00.000Z", tool: "find_people", project: "a.io", result: "ok" },
    { at: "2026-11-20T12:01:00.000Z", tool: "get_person", project: "another project", result: "steered" },
    { at: "2026-11-20T12:01:30.000Z", tool: "list_projects", project: null, result: "frozen" },
    { at: "2026-11-20T12:01:40.000Z", tool: "call_connector", project: "a.io", result: "awaiting" },
  ],
  ...o,
});
const rule = (o: Partial<SecurityRule> = {}): SecurityRule => ({ rule: "REPEAT_LOOP", reason: "x", lane: "yellow", fixed: false, state: "shadow", set: false, since: null, ...o });

describe("an incident card", () => {
  it("shows who, with which client, why, and every call with its project", () => {
    const c = incidentCard(incident());
    expect(c.title).toBe("Reading people one by one is limited to 200 people an hour on this connection.");
    expect(c.who).toBe("ann@x.io, claude-code 2.0.1");
    expect(c.rows.map(r => r.project)).toEqual(["a.io", "another project", "No project", "a.io"]);
    expect(c.rows.map(r => r.result)).toEqual(["Answered", "Steered", "Frozen", "Waiting for a yes"]);
    expect(c.actions).toEqual(["release15", "release", "revoke"]);
  });
  it("has no buttons for the agent's own member or a closed incident, and says how it ended", () => {
    expect(incidentCard(incident({ canRelease: false, canRevoke: false })).actions).toEqual([]);
    const closed = incidentCard(incident({ canRelease: false, closedAt: "2026-11-20T13:00:00.000Z", outcome: "revoked" }));
    expect(closed.status).toBe("Revoked");
    expect(incidentCard(incident()).status).toBe("Frozen");
  });
  it("tells the agent's own person who releases it: someone else, or they when no one else can", () => {
    expect(incidentCard(incident()).note).toBeNull();
    expect(incidentCard(incident({ own: true, canRelease: false })).note).toMatch(/An owner or admin of the project releases it, not you/);
    const alone = incidentCard(incident({ own: true, canRelease: true }));
    expect(alone.actions).toEqual(["release15", "release", "revoke"]);
    expect(alone.note).toMatch(/No other owner or admin can release it, so you can/);
    expect(incidentCard(incident({ own: true, canRelease: false, closedAt: "2026-11-20T13:00:00.000Z", outcome: "released" })).note).toBeNull();
  });
});

describe("releasing your own agent", () => {
  it("asks first, only for your own agent, and says to revoke it if it did something you didn't ask for", () => {
    expect(releaseQuestion(incident(), "release")).toBeNull();
    expect(releaseQuestion(incident({ own: true, canRelease: true }), "release15")?.title).toBe("Release your own agent for 15 minutes?");
    const q = releaseQuestion(incident({ own: true, canRelease: true }), "release")!;
    expect(q.title).toBe("Release your own agent?");
    expect(q.body).toMatch(/revoke it instead/);
  });
});

describe("a rule row", () => {
  it("names the state in plain words and is locked for members", () => {
    expect(ruleRow(rule(), true)).toMatchObject({ label: "Note it", disabled: false, name: "An agent stuck in a loop", reason: "The same request more than 5 times in 2 minutes." });
    expect(ruleRow(rule({ state: "enforce" }), false)).toMatchObject({ label: "Stop it", disabled: true });
    expect(ruleRow(rule({ state: "off" }), true).label).toBe("Off");
  });
  it("shows a rule that is always on as such, with no switch even for an admin", () => {
    expect(ruleRow(rule({ rule: "WRITE_ON_READ", lane: "green", fixed: true, state: "enforce" }), true)).toMatchObject({ label: "Always on", disabled: true });
  });
});

describe("revoking", () => {
  it("asks first, naming whose agent and what stops", () => {
    const q = revokeQuestion(incident());
    expect(q.title).toBe("Revoke ann@x.io's agent?");
    expect(q.body).toMatch(/claude-code 2\.0\.1/);
    expect(q.body).toMatch(/can't be undone/);
  });
});

describe("an agent's request card", () => {
  const request = (o: Partial<SecurityApproval> = {}): SecurityApproval => ({
    id: "a1", violation: "BULK_PEOPLE_READ", ask: "read more people after reading 230 in the last hour", tool: "find_people",
    client: "claude-code", version: "2.0.1", member: { id: "m1", email: "mykola@x.io", name: "Mykola" },
    askedAt: "2026-11-20T12:00:00.000Z", expiresAt: "2026-11-20T12:30:00.000Z", canAnswer: true, ...o,
  });
  it("says whose agent wants what, and offers Allow for 15 minutes and Freeze this agent", () => {
    const c = approvalCard(request());
    expect(c.title).toBe("Mykola's agent (claude-code) wants to read more people after reading 230 in the last hour.");
    expect(c.when).toMatch(/^Asked .+, lapses at .+$/);
    expect(c.actions.map(a => APPROVAL_LABEL[a])).toEqual(["Allow for 15 minutes", "Freeze this agent"]);
  });
  it("names the member by email with no name, leaves out an unknown client, and has no buttons for a member", () => {
    const c = approvalCard(request({ member: { id: "m1", email: "mykola@x.io", name: null }, client: null, canAnswer: false }));
    expect(c.title).toBe("mykola@x.io's agent wants to read more people after reading 230 in the last hour.");
    expect(c.actions).toEqual([]);
  });
  it("names the tainted egress rule", () => {
    expect(ruleRow(rule({ rule: "TAINTED_EGRESS" }), true).name).toBe("Acting after reading outside text");
  });
  it("names the tainted write rule", () => {
    expect(ruleRow(rule({ rule: "TAINTED_WRITE" }), true)).toMatchObject({ name: "Changing the project after reading outside text" });
  });
});

describe("your own agent with teammates (review of #54)", () => {
  it("you can't release it, but you can still revoke it", () => {
    const c = incidentCard(incident({ own: true, canRelease: false, canRevoke: true }));
    expect(c.actions).toEqual(["revoke"]);
  });
  it("a call on your own agent carries confirm: true; on someone else's it doesn't", () => {
    expect(actionBody(incident({ own: true }), "release15")).toEqual({ minutes: 15, confirm: true });
    expect(actionBody(incident({ own: true }), "revoke")).toEqual({ confirm: true });
    expect(actionBody(incident({ own: false }), "release")).toEqual({});
  });
});
