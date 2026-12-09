/**
 * What the generated pages say exists only in nextanalytica Cloud. Sources come from the catalogue's own list
 * (CLOUD_SOURCES in packages/core/src/sources.ts); the tools, connectors and pages are listed here, and a test holds
 * each list to the code, so a page can't claim a feature the code doesn't have or miss one it does.
 */
import { CLOUD_CONNECTOR_ROWS } from "@nextanalytica/core/cloud";
import { IN_CLOUD } from "@nextanalytica/core/features";
import { CLOUD_SOURCES } from "@nextanalytica/core/sources";

/** MCP tools only the cloud's server has: the scheduled run's tools and the survey's. */
export const CLOUD_TOOLS: readonly string[] = ["set_runner_consent", "start_run", "post_finding", "suggest_memory", "finish_run", "set_survey"];
/** Connectors only the cloud's catalogue lists, by name: the rows a build without them names as the cloud's. */
export const CLOUD_CONNECTORS: readonly string[] = CLOUD_CONNECTOR_ROWS.map(p => p.row.name).sort();
/** The note on the page of anything that exists only in the cloud: the product's own sentence. */
export const CLOUD_NOTE = `> **Note:** ${IN_CLOUD}`;
/** Hand-written pages that carry the note: the home page of each cloud-only feature. */
export const CLOUD_PAGES: readonly string[] = ["skills/setup", "skills/how-a-run-works", "skills/shopify-stack-connectors", "tracking/conversion-survey"];
export const isCloudSource = (kind: string): boolean => CLOUD_SOURCES.includes(kind);
