/**
 * The money features by name, and the check every caller makes before one (the App API, the MCP tools, the worker). The
 * plans, prices and rules that answer it live elsewhere; this file holds only the names and the open check, which allows
 * everything. It imports nothing but the meters' names.
 */

import type { Meter } from "./meters.ts";

/** The money features, each one name in code. The post-conversion survey's branch checks `conversion_survey`. */
export const FEATURES = ["ad_sources", "revenue_sources", "conversion_survey", "stack_connectors", "scheduled_skills"] as const;
export type Feature = (typeof FEATURES)[number];

/** Each feature as the start of a sentence. */
export const FEATURE_NAMES: Record<Feature, string> = {
  ad_sources: "Connecting an ad source",
  revenue_sources: "Connecting a revenue source",
  conversion_survey: "The post-conversion survey",
  stack_connectors: "A Klaviyo or Gorgias connector",
  scheduled_skills: "Running a skill on a schedule",
};

/** What stands where a feature of the cloud would be, in a build without it. */
export const IN_CLOUD = "Available in nextanalytica Cloud.";

/** A source's category to the feature it needs: ad networks and revenue (orders, payments); the rest are free. */
export const sourceFeature = (cat: string): Feature | null => cat === "ads" ? "ad_sources" : cat === "revenue" ? "revenue_sources" : null;

/**
 * Whether billing is enforced (BILLING_ENFORCE=on): the App API, the MCP server and the worker read it the same way. Off,
 * the default, every feature is open to every project, no trial starts and nothing is refused: the beta. The owner turns
 * it on last, once the payment provider works end to end (docs/RUNBOOK.md, "Billing").
 */
export const billingEnforced = (env: Record<string, string | undefined>) => env.BILLING_ENFORCE === "on";

export type Usage = Partial<Record<Meter, number>>;

export interface CheckOptions { adding?: number; usage?: Usage; app?: string }
export type Check = { ok: true } | { ok: false; message: string };

/** May a project use a feature now. The open one allows everything; billing, where it is present, supplies another. */
export interface Entitlements {
  readonly enforced: boolean;
  check(projectId: string, feature: Feature, o?: CheckOptions): Promise<Check>;
}

/** No billing: nothing is enforced and nothing is read. */
export const OPEN: Entitlements = { enforced: false, check: async () => ({ ok: true }) };
