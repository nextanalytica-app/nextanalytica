import { describe, expect, it } from "vitest";
import { can, canManagePerson, POLICY, type Action, type Role } from "../src/policy.ts";

/** §12 as written, one row per action: who may (owner, admin, member). */
const TABLE: Record<Action, [boolean, boolean, boolean]> = {
  delete_project: [true, false, false],
  transfer_ownership: [true, false, false],
  manage_billing: [true, false, false],
  edit_tracking: [true, true, false],
  manage_sources: [true, true, false],
  set_conversions: [true, true, false],
  manage_connectors: [true, true, false],
  team_instructions: [true, true, false],
  delete_memory: [true, true, false],
  forget_person: [true, true, false],
  manage_people: [true, true, false],
  approve_task: [true, true, false],
  own_skills: [true, true, true],
  add_memory: [true, true, true],
  save_cohort: [true, true, true],
  delete_any_cohort: [true, true, false],
  own_instructions: [true, true, true],
  use_connectors: [true, true, true],
  runner_consent: [true, true, true],
  manage_agents: [true, true, false],
  read: [true, true, true],
};

describe("the §12 table", () => {
  it("covers every action", () => expect(Object.keys(TABLE).sort()).toEqual(Object.keys(POLICY).sort()));
  for (const [action, [o, a, m]] of Object.entries(TABLE) as [Action, boolean[]][])
    it(action, () => expect([can("owner", action), can("admin", action), can("member", action)]).toEqual([o, a, m]));
  it("no role, no access", () => expect(can(undefined, "read")).toBe(false));
});

describe("changing or removing a person", () => {
  const cases: [Role, Role, boolean, "role" | "remove", boolean][] = [
    ["owner", "admin", false, "role", true],
    ["owner", "member", false, "remove", true],
    ["admin", "member", false, "role", true],
    ["admin", "admin", false, "remove", true],
    ["admin", "owner", false, "role", false],      // an admin never touches the owner
    ["admin", "owner", false, "remove", false],
    ["member", "member", false, "remove", false],  // a member can't remove others
    ["member", "member", true, "remove", true],    // but can leave
    ["admin", "admin", true, "role", false],       // nobody changes their own role
    ["owner", "owner", true, "remove", false],     // the owner leaves only by a transfer
  ];
  for (const [actor, target, self, change, ok] of cases)
    it(`${actor} ${change} ${self ? "self" : target}: ${ok ? "yes" : "no"}`, () => expect(canManagePerson(actor, target, self, change)).toBe(ok));
});
