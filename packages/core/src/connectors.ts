/**
 * The connector catalogue (BACKLOG E11.1, A34; prototype `mcp.js`, gathered on 2026-11-15):
 * tools an owner or admin connects once for the project. `url` is the vendor's own hosted MCP server; a
 * tool without one here is connected by its address ("Add your own"). Nothing here is a secret.
 *
 * Addresses from each vendor's own docs, checked against the live servers' OAuth metadata on 2026-11-17 (every one
 * offers dynamic registration). Left without one: Browserbase (its key goes in the address), HubSpot (it signs in only
 * apps registered with it beforehand: ours isn't yet), Sourcegraph (one address per company instance). LaunchDarkly's
 * hosted server isn't offered in its EU environment.
 *
 * A build may add rows of its own, each at its place (`catalogueWith`).
 */
import type { Feature } from "./features.ts";

export type ConnectorAuth = "oauth" | "api_key" | "none";
export interface CatalogConnector { id: string; name: string; /** The vendor's site, for its logo. */ site?: string; category: "biz" | "data" | "dev" | "infra" | "prod"; description: string; url?: string; auth: ConnectorAuth;
  /** Keeps only the tools the server marks read only (`keptTools`): agents read through it and change nothing. */
  readOnly?: boolean }

export const CONNECTOR_CATEGORIES: [CatalogConnector["category"], string][] = [
  ["biz", "Business operations"],
  ["data", "Data & analytics"],
  ["dev", "Developer tools & APIs"],
  ["infra", "Infrastructure"],
  ["prod", "Productivity & collaboration"],
];

export const CONNECTORS: CatalogConnector[] = [
  { id: "browserbase", name: "Browserbase", site: "browserbase.com", category: "dev", description: "Run cloud browser automation, screenshots, and page extraction.", auth: "oauth" },
  { id: "calendly", name: "Calendly", site: "calendly.com", category: "prod", description: "Schedule meetings, manage availability, and share booking links.", url: "https://mcp.calendly.com", auth: "oauth" },
  { id: "clickhouse", name: "ClickHouse", site: "clickhouse.com", category: "infra", description: "Query ClickHouse Cloud databases, schemas, and analytics.", url: "https://mcp.clickhouse.cloud/mcp", auth: "oauth" },
  { id: "cloudflare", name: "Cloudflare", site: "cloudflare.com", category: "infra", description: "Manage Cloudflare Workers, Durable Objects, and platform resources.", url: "https://mcp.cloudflare.com/mcp", auth: "oauth" },
  { id: "datadog-eu", name: "Datadog (EU)", site: "datadoghq.com", category: "data", description: "Query Datadog logs, metrics, traces, and dashboards in the EU region.", url: "https://mcp.datadoghq.eu/v1/mcp", auth: "oauth" },
  { id: "gitlab", name: "GitLab", site: "gitlab.com", category: "dev", description: "Manage GitLab issues, merge requests, pipelines, and repos.", url: "https://gitlab.com/api/v4/mcp", auth: "oauth" },
  { id: "granola", name: "Granola", site: "granola.ai", category: "dev", description: "Search Granola meeting notes, transcripts, and meeting insights.", url: "https://mcp.granola.ai/mcp", auth: "oauth" },
  { id: "hex", name: "Hex", site: "hex.tech", category: "data", description: "Search Hex workspaces, notebooks, and data analysis collaboration.", url: "https://app.hex.tech/mcp", auth: "oauth" },
  { id: "hubspot", name: "HubSpot", site: "hubspot.com", category: "biz", description: "Manage HubSpot contacts, companies, and deals.", auth: "oauth" },
  { id: "ld-ai", name: "LaunchDarkly AI Configs", site: "launchdarkly.com", category: "dev", description: "Manage LaunchDarkly AI Configs for prompts, models, and runtime AI settings.", url: "https://mcp.launchdarkly.com/mcp?toolsets=agent-control", auth: "oauth" },
  { id: "ld-flags", name: "LaunchDarkly Feature Management", site: "launchdarkly.com", category: "data", description: "Manage LaunchDarkly feature flags and release controls.", url: "https://mcp.launchdarkly.com/mcp?toolsets=flags", auth: "oauth" },
  { id: "ld-obs", name: "LaunchDarkly Observability", site: "launchdarkly.com", category: "dev", description: "Explore LaunchDarkly observability errors, sessions, logs, and traces.", url: "https://mcp.launchdarkly.com/mcp?toolsets=observability", auth: "oauth" },
  { id: "linear", name: "Linear", site: "linear.app", category: "prod", description: "Manage Linear issues, projects, teams, and workflows.", url: "https://mcp.linear.app/mcp", auth: "oauth" },
  { id: "mem0", name: "Mem0", site: "mem0.ai", category: "dev", description: "Save, search, and update AI agent memories with Mem0.", url: "https://mcp.mem0.ai/mcp/", auth: "oauth" },
  { id: "neon", name: "Neon", site: "neon.tech", category: "infra", description: "Manage Neon serverless Postgres projects, branches, and databases.", url: "https://mcp.neon.tech/mcp", auth: "oauth" },
  { id: "notion", name: "Notion", site: "notion.so", category: "prod", description: "Search and manage Notion pages, databases, and knowledge base content.", url: "https://mcp.notion.com/mcp", auth: "oauth" },
  { id: "planetscale", name: "PlanetScale", site: "planetscale.com", category: "infra", description: "Manage PlanetScale databases, branches, schemas, and insights.", url: "https://mcp.pscale.dev/mcp/planetscale", auth: "oauth" },
  { id: "postman", name: "Postman", site: "postman.com", category: "dev", description: "Manage Postman collections, tests, mocks, and API lifecycle workflows.", url: "https://mcp.postman.com/minimal", auth: "oauth" },
  { id: "semgrep", name: "Semgrep", site: "semgrep.dev", category: "dev", description: "Run Semgrep static analysis and security scans.", url: "https://semgrep.dev/api/mcp", auth: "oauth" },
  { id: "sentry", name: "Sentry", site: "sentry.io", category: "dev", description: "Inspect Sentry errors, traces, issues, and release context.", url: "https://mcp.sentry.dev/mcp", auth: "oauth" },
  { id: "sourcegraph", name: "Sourcegraph", site: "sourcegraph.com", category: "dev", description: "Search code and retrieve code intelligence across repos.", auth: "oauth" },
  { id: "stripe", name: "Stripe", site: "stripe.com", category: "biz", description: "Manage Stripe payments, billing, and API integration context.", url: "https://mcp.stripe.com", auth: "oauth" },
  { id: "supabase", name: "Supabase", site: "supabase.com", category: "infra", description: "Manage Supabase projects, databases, and branches.", url: "https://mcp.supabase.com/mcp", auth: "oauth" },
  { id: "wix", name: "Wix", site: "wix.com", category: "biz", description: "Manage Wix sites, apps, and dashboard extensions.", url: "https://mcp.wix.com/mcp", auth: "oauth" },
];

/** A catalogue row a build adds, placed right after the row whose id is `after`; an id the catalogue doesn't have puts it last. */
export interface PlacedConnector { after: string; row: CatalogConnector }
/** What a build adds to the connectors: rows at their place, and the money feature a connector needs, by its catalogue id or its server's host. */
export interface ConnectorExtras { rows: readonly PlacedConnector[]; feature(id: string, host: string): Feature | null }
/** A build that adds nothing: the open catalogue, and no connector is a money feature. */
export const NO_CONNECTOR_EXTRAS: ConnectorExtras = { rows: [], feature: () => null };

/** The open catalogue with a build's rows, each right after the row it names (in the order given), or last. CONNECTORS stays as it is. */
export const catalogueWith = (rows: readonly PlacedConnector[]): CatalogConnector[] => [
  ...CONNECTORS.flatMap(c => [c, ...rows.filter(p => p.after === c.id).map(p => p.row)]),
  ...rows.filter(p => !CONNECTORS.some(c => c.id === p.after)).map(p => p.row),
];

export const connectorById = (id: string, catalogue: readonly CatalogConnector[] = CONNECTORS) => catalogue.find(c => c.id === id);

/**
 * The tools a connector keeps when it connects: a read-only one (`readOnly` in the catalogue) only those its server
 * marks `readOnlyHint: true`, so call_connector refuses the rest as actions it doesn't have; any other keeps them all,
 * and an action not marked read only still waits for the person's yes.
 */
export const keptTools = <T extends { annotations?: Record<string, unknown> }>(kind: string, tools: T[], catalogue: readonly CatalogConnector[] = CONNECTORS): T[] =>
  connectorById(kind, catalogue)?.readOnly ? tools.filter(t => t.annotations?.readOnlyHint === true) : tools;
