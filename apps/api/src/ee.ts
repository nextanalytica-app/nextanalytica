/**
 * The App API's seam to ee/ (billing, the ad sources, the revenue sources, scheduled skills, the Shopify app and the
 * conversion survey): what ee/'s API entry supplies when it is there (main.ts loads it), and the open default when it
 * isn't: every feature open, nothing read, no billing route, nothing to end when a project goes, no source kind added, no
 * schedule or runner route, no Shopify app route, no survey part.
 * The stack connectors too: their catalogue rows and their rule come from ee/; without it, neither.
 */
import type { Express, Request, RequestHandler, Response } from "express";
import type pg from "pg";
import type { Mailer, Session } from "@nextanalytica/auth";
import { NO_CONNECTOR_EXTRAS, type ConnectorExtras } from "@nextanalytica/core/connectors";
import { OPEN, type Entitlements } from "@nextanalytica/core/features";
import type { CatalogSource } from "@nextanalytica/core/sources";
import type { Db } from "@nextanalytica/db/scope";
import type { SkillRow } from "@nextanalytica/db/skills";
import type { Projects } from "./projects.ts";
import type { Skills } from "./skills.ts";
import type { KeyCheck, Provider } from "./sources.ts";

/** app.ts's signedIn: signed in or 401, errors as `{ error }`, a change that succeeds audited under its action. */
export type SignedIn = (h: (req: Request, res: Response, s: Session) => Promise<unknown>, action?: string) => RequestHandler;

/** app.ts's internal: the MCP server's call for a member, errors as `{ error }`, a change that succeeds audited under its action. */
export type Internal = (h: (req: Request, memberId: string, res: Response) => Promise<unknown>, action: string) => RequestHandler;

/** Routes of ee/'s own, mounted at the two places routes of their kind are. */
export interface ApiRoutes {
  /** Routes that aren't a page of ours (another service's signature or token): before the page checks. */
  mountRaw(app: Express): void;
  /** Signed-in routes, at their place among the project's. */
  mount(app: Express, r: { signedIn: SignedIn; p: (req: Request, k: string) => string }): void;
}

/** Billing's routes (the provider's webhook raw; the Plan section's and the account's where they always were), and what a project's removal ends. */
export interface ApiBilling extends ApiRoutes {
  /** Before a project is removed: reads what must end with it, and returns what ends it once the removal went through. */
  beforeDelete(projectId: string): Promise<() => Promise<void>>;
}

/** The sources ee/ implements: Sources asks it for what a kind needs to connect. */
export interface ApiSourceKinds {
  /** The catalogue kinds implemented here. */
  kinds: readonly string[];
  /** Sign-in apps of its own, by the catalogue's signIn. */
  providers: Partial<Record<CatalogSource["signIn"], Provider>>;
  /** A sign-in scope by kind, for a provider core has (Google's). */
  scopes: Record<string, string>;
  keyChecks: Record<string, KeyCheck>;
  /** A kind's own key shape: the sentence that refuses the key, or null. A kind without one has the common shape. */
  keyShape?: Record<string, (key: string) => string | null>;
  /** After a key connect is kept and the old sign-in's deletion queued, before the first sync is queued. `before`: the source's row before this connect, if it had one. */
  afterKey?(db: Db, o: { projectId: string; sourceId: string; kind: string; before?: { account_name: string | null }; account?: string }): Promise<void>;
  /** Kinds whose sign-in app is set but that can't sync yet. */
  closed: readonly string[];
  /** Before a connect is kept. `account`: undefined at the start of a sign-in, "key" for a key, the vendor's answer on the way back. Refuses by throwing. */
  before(db: Db, projectId: string, x: CatalogSource, account?: string | null): Promise<void>;
  /** Before a source that waits for a choice, or errored, is chosen: it becomes a connected one. */
  beforeChoose(db: Db, projectId: string, s: { kind: string; status: string }): Promise<void>;
}

/** Scheduled skills, from ee/: a skill's schedule, what switching a built-in on also does, and the runner's setup. */
export interface ApiScheduledSkills {
  /** A skill's schedule route, where it always was: right after the skill's switch. */
  mountSchedule(app: Express, r: { signedIn: SignedIn; p: (req: Request, k: string) => string; skills: Skills }): void;
  /** The runner's routes, where they always were: after the weekly email's. */
  mountRunner(app: Express, r: { signedIn: SignedIn; p: (req: Request, k: string) => string }): void;
  /** In the switch's own transaction, once a skill is newly on for a member: a built-in's usual schedule. */
  switchedOn(t: Pick<Db, "query">, x: { projectId: string; memberId: string; skill: SkillRow }): Promise<void>;
}

/** The conversion survey's part of a project: what its output and the tag's config gain. */
export interface ProjectSurvey {
  /** What a project's output gains, from when the survey was switched on (`survey`); nothing in a build without it. */
  output(surveyAt: Date | null): Record<string, unknown>;
  /** The `sv` of the tag's config: who is asked, from the project's conversions; none while it is off. */
  triggers(db: Db, projectId: string, surveyAt: Date | null): Promise<[string, string][]>;
}

export interface ApiConversionSurvey extends ProjectSurvey {
  /** The MCP server's route, where it always was (after the tag's, before the releases'). */
  mountInternal(app: Express, r: { internal: Internal; json: RequestHandler; projects: Projects }): void;
  /** The Site window's route, where it always was (after the tags', before the token's). */
  mount(app: Express, r: { signedIn: SignedIn; p: (req: Request, k: string) => string; projects: Projects }): void;
}

export interface ApiEe {
  entitlements(global: pg.Pool, o: { enforce: boolean }): Entitlements;
  billing(projects: Projects, o: { enforce: boolean; admins?: Set<string> }): ApiBilling;
  sources(projects: Projects): ApiSourceKinds;
  scheduledSkills(projects: Projects, o: { master: Buffer }): ApiScheduledSkills;
  /** Connector rows of its own and the money feature a connector needs. */
  stackConnectors: ConnectorExtras;
  /** The Shopify app: its page in Shopify admin and Shopify's webhooks (raw), and the Connect screen's link code (signed in). */
  shopifyApp(projects: Projects, o: { master: Buffer; mailer: Mailer; http?: typeof fetch }): ApiRoutes;
  conversionSurvey: ApiConversionSurvey;
}

/** No ee/: no source kind is added, and nothing is refused. */
export const NO_SOURCE_KINDS: ApiSourceKinds = { kinds: [], providers: {}, scopes: {}, keyChecks: {}, closed: [], before: async () => {}, beforeChoose: async () => {} };

/** No ee/: no schedule route, no runner route, and switching a skill on adds nothing. */
export const NO_SCHEDULED_SKILLS: ApiScheduledSkills = { mountSchedule() {}, mountRunner() {}, switchedOn: async () => {} };
/** No ee/: a project has no survey part, and no route is mounted. */
export const NO_CONVERSION_SURVEY: ApiConversionSurvey = { output: () => ({}), triggers: async () => [], mountInternal() {}, mount() {} };

/** No ee/: open. */
export const OPEN_API: ApiEe = {
  entitlements: () => OPEN,
  billing: () => ({ mountRaw() {}, mount() {}, beforeDelete: async () => async () => {} }),
  sources: () => NO_SOURCE_KINDS,
  scheduledSkills: () => NO_SCHEDULED_SKILLS,
  stackConnectors: NO_CONNECTOR_EXTRAS,
  shopifyApp: () => ({ mountRaw() {}, mount() {} }),
  conversionSurvey: NO_CONVERSION_SURVEY,
};
