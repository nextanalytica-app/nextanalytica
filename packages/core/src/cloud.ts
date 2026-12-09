/**
 * What only nextanalytica Cloud has, each by its name and one line on what it gives, and how to get it: what a build
 * without those parts shows where they would be. Names and words only: the parts themselves are not in such a build.
 */
import type { PlacedConnector } from "./connectors.ts";
import { IN_CLOUD, type Feature } from "./features.ts";
import { OUR_HOSTS } from "./hosts.ts";

/** Where a person signs up for the cloud: its web app, where the site's own Get started goes. */
export const CLOUD_SIGNUP = OUR_HOSTS.app;
/** The words of the action next to IN_CLOUD on a screen. */
export const CLOUD_ACTION = "Connect in the cloud";
/** What a person should know before they go: nothing moves with them. */
export const CLOUD_FRESH = "A project there starts empty: the history this self-host collected isn't carried over.";
/** How to get a feature of the cloud, in one sentence an API answer or an agent can pass on. */
export const CLOUD_HOW = `To get it, sign up at ${CLOUD_SIGNUP} and add the site there; history collected on a self-host isn't carried over.`;
/** Where a feature is and how to get it: what a refusal says in a build without it. */
export const IN_CLOUD_HOW = `${IN_CLOUD} ${CLOUD_HOW}`;

/** The Shopify app has no money feature of its own name (it comes with the Shopify source), so it has its own id here. */
export type CloudOnlyId = Feature | "shopify_app";
/** Everything only the cloud has, in the order a screen lists it. A line fits one row of a window: 70 characters at most. */
export const CLOUD_ONLY: readonly { id: CloudOnlyId; name: string; gives: string }[] = [
  { id: "ad_sources", name: "Ad sources", gives: "Google Ads, Meta Ads and ChatGPT Ads: spend and campaigns." },
  { id: "revenue_sources", name: "Revenue sources", gives: "Stripe, Odoo and Shopify: payments and orders by source." },
  { id: "shopify_app", name: "The Shopify app", gives: "Adds the tag to a shop and copies its paid orders." },
  { id: "conversion_survey", name: "Post-conversion survey", gives: "Your site asks “How did you hear about us?” right after a conversion." },
  { id: "scheduled_skills", name: "Scheduled skills", gives: "A skill runs on the schedule you set and reports what it finds." },
  { id: "stack_connectors", name: "Klaviyo and Gorgias connectors", gives: "Your agent reads Klaviyo campaigns and Gorgias tickets." },
];
/** One of them's line. */
export const cloudGives = (id: CloudOnlyId): string => CLOUD_ONLY.find(x => x.id === id)!.gives;

/**
 * The connectors only the cloud's catalogue has, by name and description, each at the place the cloud lists it. No
 * address and no rule: a build without them lists these rows as the cloud's and connects none of them.
 */
export const CLOUD_CONNECTOR_ROWS: readonly PlacedConnector[] = [
  { after: "hex", row: { id: "gorgias", name: "Gorgias", site: "gorgias.com", category: "biz", description: "Read Gorgias tickets, customers, satisfaction scores, and support stats.", auth: "oauth", readOnly: true } },
  { after: "hubspot", row: { id: "klaviyo", name: "Klaviyo", site: "klaviyo.com", category: "biz", description: "Read Klaviyo campaign and flow performance, segments, and profiles.", auth: "oauth", readOnly: true } },
];
