/**
 * Who may do what on a project (DATA-ARCHITECTURE §12, "People's roles", A36). This table is the one source: the App
 * API and the MCP server both ask `can`, and nothing else in the code compares role names. Each role can do everything
 * the role below it can, so each action names the lowest role that may do it.
 */
export type Role = "owner" | "admin" | "member";

export const ROLES: readonly Role[] = ["owner", "admin", "member"];
const RANK: Record<Role, number> = { member: 0, admin: 1, owner: 2 };

/** §12, one action per row; the comment is the row's wording. */
export const POLICY = {
  delete_project: "owner",          // Delete the project; transfer ownership
  transfer_ownership: "owner",
  manage_billing: "owner",         // The project's plan: upgrade, use Studio, manage or cancel (billing design 2026-11-30)
  edit_tracking: "admin",           // Tag and extra domains (also the time zone and currency, set in Tracking)
  manage_sources: "admin",          // sources (connect, disconnect)
  set_conversions: "admin",         // what counts as a conversion: a project setting, like the tag
  manage_connectors: "admin",       // Connectors: add, disconnect, block one, block or allow all
  team_instructions: "admin",       // Team instructions
  delete_memory: "admin",           // Delete memory
  forget_person: "admin",           // Erase one person of the site's visitors (forget_person, §7.18)
  manage_people: "admin",           // Invite people, change roles, remove someone from Access (an admin: not the owner)
  approve_task: "admin",            // Approve and undo a task (Publisher)
  own_skills: "member",             // Own skills: write, switch on, copy a teammate's, schedule
  add_memory: "member",             // Add to memory (grp = business)
  save_cohort: "member",            // Save a cohort of people (save_cohort, §7.18); delete one's own (delete_cohort)
  delete_any_cohort: "admin",       // Delete a cohort someone else saved (delete_cohort)
  own_instructions: "member",       // Own instructions ("just for you")
  use_connectors: "member",         // Use connectors through their own agent
  runner_consent: "member",         // Agree to run the team's scheduled skills
  manage_agents: "admin",           // Security: release or revoke a frozen agent, switch steering rules (agentic steering)
  read: "member",                   // Read everything about the project through their agent
} as const satisfies Record<string, Role>;

export type Action = keyof typeof POLICY;

export const can = (role: Role | undefined | null, action: Action): boolean => !!role && RANK[role] >= RANK[POLICY[action]];

/**
 * Changing someone's role or removing them from Access: owners and admins may, but never the owner's own row (the owner
 * changes only by a transfer). Anyone but the owner may remove themselves (leave).
 */
export function canManagePerson(actor: Role, target: Role, self: boolean, change: "role" | "remove"): boolean {
  if (target === "owner") return false;
  if (self) return change === "remove";
  return can(actor, "manage_people");
}

/** The roles an invite or a role change may give: never owner, which only a transfer gives. */
export const GRANTABLE: readonly Role[] = ["admin", "member"];

export const isRole = (x: unknown): x is Role => typeof x === "string" && (ROLES as readonly string[]).includes(x);
