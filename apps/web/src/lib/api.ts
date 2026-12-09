/**
 * The App API, as the web app calls it: same origin, the session cookie, JSON both ways. A failed call throws an
 * `ApiError` with the server's own plain message, which the screens show as is.
 */
export class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** `host`: another of our hosts (a region's, to add a project there from dash), with the session cookie. */
export async function api<T>(path: string, init: { method?: string; body?: unknown; host?: string } = {}): Promise<T> {
  const other = !!init.host && init.host !== location.origin;
  const res = await fetch(`${other ? init.host : ""}/api${path}`, {
    method: init.method ?? "GET",
    credentials: other ? "include" : "same-origin",
    headers: init.body === undefined ? undefined : { "Content-Type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  }).catch(() => { throw new ApiError(0, "Can't reach nextanalytica. Check your connection and try again."); });
  if (res.status === 204) return undefined as T;
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, out.error ?? "Something went wrong on our side. Try again in a minute.");
  return out as T;
}

export type Region = "eu" | "us";
export type Role = "owner" | "admin" | "member";

/** How a project is shown: its domain, else its name (an agent makes a project before the app has an address). */
export const label = (p: { name: string; domain: string | null }) => p.domain ?? p.name;

/** A project's line in the list: tracking once it is live, which a project made live by go_live is with no verified domain. */
/** How often a project's page asks again: every 5 s until it's live (a verified domain or go_live), then every 10 s
 * until the agent first reads, then no more. */
export const pollEvery = (p: { live: boolean; setup: { agentRead: boolean } } | undefined): number | false =>
  !p ? false : !p.live ? 5000 : !p.setup.agentRead ? 10_000 : false;
export const listLine = (p: { live: boolean; verified: boolean; people: number }) =>
  p.live ? `Live, ${p.people} ${p.people === 1 ? "person" : "people"} with access` : "Not tracking until the tag is found";

/** How long a project's history is, for people: in months from two on (400 days is 13 months), else in days. */
export const keptFor = (days: number) => {
  const months = Math.round(days / 30.4375);
  return months >= 2 ? `${months} months` : `${days} ${days === 1 ? "day" : "days"}`;
};

export interface Me {
  member: { id: string; email: string; name: string | null };
  /** `people`: how many have access to the project, you included. */
  /** `live`: its events are stored (a verified domain, main or extra, or go_live); `verified`: only the main domain's tag found. */
  projects: { id: string; num: number; name: string; domain: string | null; region: Region; role: Role; verified: boolean; live: boolean; people: number }[];
  /** The owner of nextanalytica (ADMIN_EMAILS): the account menu has Admin. */
  admin?: boolean;
}
/** The project page's three counts (E7.8). */
export interface Pulse { visitorsNow: number; visitsToday: number; eventsStored: number; keepDays: number }
/** "Keep a longer history": the window kept now, and the length this person asked for (interest only, E12.4). */
export interface Keep { keepDays: number; asked: number | null; options: number[] }

export interface App { id: string; platform: "ios" | "android"; appId: string; verifiedAt: string | null }
/** An app's row in Tracking: its platform, its id and where it stands. */
export const appLine = (a: App) => ({ platform: a.platform === "ios" ? "iOS" : "Android", appId: a.appId, state: a.verifiedAt ? "Verified" : "Waiting for a release build" });

export interface Project {
  /** `domain` is null for a project made by name that has none yet: show it with `label`. */
  id: string; num: number; name: string; live: boolean; domain: string | null; region: Region; role: Role; tz: string; currency: string; platform: string | null;
  keepDays: number; verifiedAt: string | null; token: string; tag: string; serverKeyAt: string | null;
  domains: { id: string; domain: string; verifiedAt: string | null }[];
  /** Mobile apps (add_app): verified by the first release build. Missing from an API older than apps (a rollback): read it with ?. */
  apps: App[];
  /** Vendor tags (Settings → Tags): each vendor's id, or null when it's off, and whether they wait for the visitor's yes. */
  tags?: VendorTags;
  /** The post-conversion survey ("How did you hear about us?"): on since when. Missing from an API older than it: read it with ?. */
  survey?: Survey;
  /** For the person looking: has their agent signed in, and has it read this project's numbers yet. */
  setup: { agentConnected: boolean; agentRead: boolean };
  /** The tag check's last reading per domain (E4.2): the page's HTML and the site's CSP. */
  health: { domain: string; checkedAt: string; reachable: boolean; tagInHtml: boolean; keyOk: boolean; cspFixes: string[]; error: string | null }[];
}
export interface People {
  people: { memberId: string; email: string; name: string | null; role: Role; since: string; me: boolean }[];
  invites: { id: string; email: string; role: Role; expiresAt: string; expired: boolean }[];
}

/** Skills (E9.3, E9.6): personal, switched on, written, copied and scheduled per member. */
export interface SkillSchedule { cron: string; words: string; tz: string; next_run_at: string | null }
export interface SkillBase {
  id: string; slug: string; name: string; description: string; origin: "builtin" | "store" | "member";
  author: { id: string; name: string } | null; default_schedule: string | null; check_rule: string | null; needs: string | null; copied_from: string | null;
}
export interface SkillItem extends SkillBase { on: boolean; schedule: SkillSchedule | null }
export interface TeamSkill extends SkillBase { used_by: { id: string; name: string; schedule: string }[]; copied: boolean }
export interface Skills { yours: SkillItem[]; team: TeamSkill[]; more: SkillBase[] }
export interface SkillPage {
  id: string; slug: string; origin: SkillBase["origin"]; md: string; body: string; version: number;
  author: { id: string; name: string } | null; editable: boolean; on: boolean; schedule: SkillSchedule | null;
  default_schedule: string | null; default_cron: string | null; check_rule: string | null; needs: string | null; copied_from: string | null;
}

/** The weekly email (Monday 08:00 in the project's time zone): your own switch and language; `lang` null is the project's. */
export interface WeeklyEmailState { on: boolean; default_on: boolean; lang: "en" | "uk" | null; project_lang: "en" | "uk"; tz: string }

/** Project knowledge (E9.1, E9.2): the team's instructions, yours, and the team's memory. */
export interface Knowledge {
  instructions: { body: string; updatedAt: string | null; updatedBy: string | null; editable: boolean };
  mine: { body: string };
  /** The project's one main goal (`by` is its date as YYYY-MM-DD), or null. */
  goal: { body: string; by: string | null } | null;
  memory: { id: string; grp: "business" | "decisions" | "results"; body: string; from: string; at: string; validUntil: string | null }[];
  canForget: boolean;
  limits: { instructions: number; mine: number; memory: number; goal: number };
}

/**
 * Sources (E8.7): where the agent's numbers come from besides the tag. The server sends only the sources v1 can read;
 * `available` is false while a source's sign-in isn't set up on our side, and only owners and admins may connect.
 */
export interface SourceItem {
  kind: string; name: string; cat: string; desc: string; site: string; signIn: "google" | "facebook" | "key" | "other"; reads: string[]; available: boolean;
  /** True where the row is the cloud's and this build doesn't implement it. */
  cloud?: boolean;
  /** A `key` source: where in the vendor's app the person finds the key. */
  keyHelp: string | null;
  /** A `key` source on the person's own server (Odoo): its address, and the database when it has several. */
  keyFields: { id: "url" | "db" | "shop" | "client_id"; label: string; placeholder: string; optional?: boolean }[];
  /** What the vendor calls the secret, when it isn't "API key" (Shopify: "Client secret"). */
  keyLabel: string | null;
  connected: null | { sourceId: string; account: string | null; status: "connected" | "choose" | "error"; lastSync: string | null; error: string | null;
    /** What the sign-in can read (sites, properties, accounts), best matches first, and the one it reads. */
    choice: string | null; candidates: { id: string; name: string; uri: string; match: "exact" | "sub" | "other" }[];
    /** GA4 and Search Console: the import of past days. `from` is the oldest day asked for, `reached` the oldest imported so far; `skipped`: another connection of the kind imports it. */
    history: null | { status: "pending" | "running" | "done" | "failed" | "skipped"; from: string | null; reached: string | null } };
}
export interface Sources { canConnect: boolean; recommended: string[]; categories: { id: string; name: string }[]; sources: SourceItem[] }

/** Schedules run on (E10.1): whether this member's own Claude runs their scheduled skills, and their setup. */
export interface RunnerState {
  runsOn: { me: boolean; name: string | null } | null;
  me: { allowed: boolean; connected: boolean; mode: "token" | "quick" | null; working: boolean; problem: string | null; test: { status: string; reason: string | null; sessionUrl: string | null } | null };
  prompt: string;
  /** Quick setup: the one line for Claude Code. */
  scheduleLine: string;
  routinesUrl: string;
}

/** A project's vendor tags (Settings → Tags): each vendor's id, or null when it's off, and whether they wait for the visitor's yes. */
export type VendorTags = { wait: boolean; ga: string | null; aw: string | null; fb: string | null; changedAt: string | null };
/** None on, waiting for the yes: what the API means when it sends no tags. */
export const NO_TAGS: VendorTags = { wait: true, ga: null, aw: null, fb: null, changedAt: null };
/** The post-conversion survey: on since when (ISO), or off (`since` null). */
export type Survey = { on: boolean; since: string | null };
