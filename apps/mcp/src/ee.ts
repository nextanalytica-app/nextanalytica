/**
 * The MCP server's seam to ee/ (billing, scheduled skills and the survey's tool): what ee/'s MCP entry supplies when it
 * is there (main.ts loads it), and the open default when it isn't: every feature open, nothing read, no tool, word or
 * skill field added for scheduled skills, no survey tool.
 * The stack connectors too: their catalogue rows and their rule come from ee/; without it, neither.
 */
import type pg from "pg";
import { NO_CONNECTOR_EXTRAS, type ConnectorExtras } from "@nextanalytica/core/connectors";
import { OPEN, type Entitlements } from "@nextanalytica/core/features";
import type { Feature } from "@nextanalytica/core/features";
import type { ToolClass } from "@nextanalytica/core/steering";
import type { Db } from "@nextanalytica/db/scope";
import type { SkillView } from "@nextanalytica/db/skills";
import type { Kit } from "./tools/kit.ts";

/** Tools of ee/'s own: registered right after the core tool `after` names, with the kit core's tools use. */
export interface McpTools {
  after: string;
  register(k: Kit): void;
  /** Every tool `register` registers, each with its steering class ({} for none of them). */
  classes: Record<string, ToolClass>;
}
/** Where a feature's words go in the server's instructions, in core tools' descriptions and in their answers; nothing is said there without it. */
export type WordPlace = "guide.after_yes" | "list_skills.yours" | "get_skill.what" | "guide.changes" | "get_dashboard.heard_from" | "get_dashboard.no_answers";
/** What ee/ adds to the skill tools' answers. */
export interface McpSkillFields {
  /** list_skills: more on each of the member's own skills, after `on`. */
  yours(x: SkillView): Record<string, unknown>;
  /** list_skills: a teammate who has a skill on, in words. */
  usedBy(u: { name: string; schedule: string }): string;
  /** list_skills: its closing note. */
  note: string;
  /** get_skill: more on one skill, after `author`. */
  one(db: Db, x: { projectId: string; memberId: string; skillId: string }): Promise<Record<string, unknown>>;
  /** get_context: more on each skill that is on, after `description`. */
  inContext(x: SkillView): Record<string, unknown>;
}
/** What one feature of ee/ adds to the MCP server; each member only where the feature has it. */
export interface McpFeature { tools?: McpTools[]; words?: Partial<Record<WordPlace, string>>; skills?: McpSkillFields }
export const NO_FEATURE: McpFeature = {};

export interface McpEe {
  entitlements(global: pg.Pool, o: { enforce: boolean }): Entitlements;
  scheduledSkills: McpFeature;
  /** Connector rows of its own and the money feature a connector needs. */
  stackConnectors: ConnectorExtras;
  conversionSurvey: McpFeature;
}
/** The features of an entry, without billing's check and the connectors' rows (the store's): what a server is built with. */
export type McpFeatures = Omit<McpEe, "entitlements" | "stackConnectors">;

/** No ee/: open. */
export const OPEN_MCP: McpEe = { entitlements: () => OPEN, scheduledSkills: NO_FEATURE, stackConnectors: NO_CONNECTOR_EXTRAS, conversionSurvey: NO_FEATURE };

/** The features in the order their words are said. A feature added to McpEe is added here. */
export const mcpFeatures = (f: McpFeatures = OPEN_MCP): McpFeature[] => [f.scheduledSkills, f.conversionSurvey];
/** Every tool set's steering classes in one record, in feature order then set order: what classesWith is given. */
export const ownClasses = (f?: McpFeatures): Record<string, ToolClass> =>
  Object.assign({}, ...mcpFeatures(f).flatMap(x => (x.tools ?? []).map(t => t.classes))) as Record<string, ToolClass>;
/** A place's words: each feature's, in order; "" when none has any. */
export const wordsAt = (f: McpFeatures | undefined, place: WordPlace): string => mcpFeatures(f).map(x => x.words?.[place] ?? "").join("");
/** A feature this build has no part for: the open default, or one that adds nothing. */
const missing = (x: McpFeature) => x === NO_FEATURE || (!x.tools && !x.words && !x.skills);
/** The money features this build's server has no part for, by name: get_context says IN_CLOUD for each, and how to get them. */
export const cloudOnly = (f: McpFeatures = OPEN_MCP): Feature[] =>
  [...(missing(f.scheduledSkills) ? ["scheduled_skills" as const] : []), ...(missing(f.conversionSurvey) ? ["conversion_survey" as const] : [])];
