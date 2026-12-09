/**
 * Starts the MCP server: OAuth for agents, sign-in by email link, and the tools. PUBLIC_URL is the address agents
 * reach (https in production). Each region has its own Postgres and ClickHouse URL; locally both regions are databases
 * on the one stack (`pnpm --filter @nextanalytica/db migrate` makes them). Dev tokens (NA_DEV_TOKENS="token=member-uuid,...") and the console mailer are for local
 * use only and refuse to start in production.
 */
import { billingEnforced } from "@nextanalytica/core/features";
import { installHosts } from "@nextanalytica/core/hosts";
import { loadEe } from "@nextanalytica/platform/ee";
import { OPEN_MCP, type McpEe } from "./ee.ts";
import { createClient } from "@clickhouse/client";
import pg from "pg";
import { createApp } from "./app.ts";
import { mailerFromEnv } from "@nextanalytica/auth/mailers";
import { signupEmails } from "@nextanalytica/auth";
import { masterKey } from "@nextanalytica/db/secrets";
import { Store } from "./store.ts";
import { internalApi } from "./internal-api.ts";
import { captureError, flushErrors, initErrors } from "@nextanalytica/platform/errors";
import { checkEnv, describeEnv } from "@nextanalytica/platform/config";
import { scrubText } from "@nextanalytica/platform/logger";
import { analyticsFrom } from "./mcp-analytics.ts";

// the error tracker (E2.8): SENTRY_DSN set, unexpected errors go there scrubbed; unset, nothing is sent
initErrors("mcp");
// settings checked before anything connects (E2.3): in production, every missing or wrong one is named at once
checkEnv("mcp");
// ee/ (billing and the survey's tool) when this install has it; without it every feature is open and there is no survey tool
const ee = (await loadEe<McpEe>("mcp")) ?? OPEN_MCP;
console.log(JSON.stringify({ level: "info", msg: "starting", ...describeEnv("mcp") }));
process.on("unhandledRejection", e => { console.error(JSON.stringify({ level: "error", msg: "unhandled rejection", error: scrubText(String((e as Error)?.message ?? e)).slice(0, 300) })); captureError(e); });
process.on("uncaughtException", e => { console.error(JSON.stringify({ level: "error", msg: "uncaught exception", error: scrubText(e.message) })); captureError(e); void flushErrors(2000).finally(() => process.exit(1)); });

const env = (k: string, d?: string) => { const v = process.env[k] ?? d; if (v === undefined) throw new Error(`${k} is not set`); return v; };
const production = process.env.NODE_ENV === "production";
const port = Number(env("PORT", "8788"));
const publicUrl = new URL(env("PUBLIC_URL", `http://localhost:${port}`));
const global = new pg.Pool({ connectionString: env("PG_GLOBAL_URL", "postgres://connector:dev-only@127.0.0.1:15432/na_global") });
// the open regions (REGIONS, both locally): a region not listed has no database here
const open = env("REGIONS", "eu,us").split(",").map(r => r.trim());
const eu = open.includes("eu"), us = open.includes("us");
const store = new Store(global, {
  ...(eu && { eu: new pg.Pool({ connectionString: env("PG_EU_URL", "postgres://connector:dev-only@127.0.0.1:15432/na_eu") }) }),
  ...(us && { us: new pg.Pool({ connectionString: env("PG_US_URL", "postgres://connector:dev-only@127.0.0.1:15432/na_us") }) }),
}, ee.stackConnectors);
const ch = {
  ...(eu && { eu: createClient({ url: env("CLICKHOUSE_EU_URL", "http://na_mcp:dev-only@127.0.0.1:18123/nextanalytica") }) }),
  ...(us && { us: createClient({ url: env("CLICKHOUSE_US_URL", "http://na_mcp:dev-only@127.0.0.1:18123/nextanalytica_us") }) }),
};
// the agents' reads, as the reader (§12 Isolation): its row policy shows only the project a query names
const chRead = {
  ...(eu && { eu: createClient({ url: env("CLICKHOUSE_EU_READ_URL", "http://na_agent:dev-only@127.0.0.1:18123/nextanalytica") }) }),
  ...(us && { us: createClient({ url: env("CLICKHOUSE_US_READ_URL", "http://na_agent:dev-only@127.0.0.1:18123/nextanalytica_us") }) }),
};
const devTokens = new Map(env("NA_DEV_TOKENS", "").split(",").filter(Boolean).map(x => x.split("=") as [string, string]));
if (production && devTokens.size) throw new Error("production allows no dev tokens"); // and a mailer: mailerFromEnv refuses the console

// the App API's internal routes, for the setup tools (task: agent setup); without both settings those tools say they are unavailable
const api = process.env.API_INTERNAL_URL && process.env.MCP_SERVICE_TOKEN ? internalApi(process.env.API_INTERNAL_URL, process.env.MCP_SERVICE_TOKEN) : undefined;
const install = installHosts(process.env);
const { app, mcpUrl } = createApp({ mcpAnalytics: analyticsFrom(process.env), entitlements: ee.entitlements(global, { enforce: billingEnforced(process.env) }), ee, store, ch, chRead, global, publicUrl, mailer: mailerFromEnv(), signupEmails: signupEmails(process.env), devTokens, cookieDomain: process.env.COOKIE_DOMAIN, install, tagPackage: process.env.TAG_PACKAGE_PUBLISHED === "1", rnPackage: process.env.RN_PACKAGE_PUBLISHED === "1", wizard: process.env.TAG_WIZARD_PUBLISHED === "1", metricsToken: process.env.METRICS_TOKEN, master: masterKey(), api });
app.listen(port, () => console.log(`nextanalytica MCP: ${mcpUrl.href}`));
