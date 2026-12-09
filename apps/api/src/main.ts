/**
 * Starts the App API. PUBLIC_URL is the web app's address (the API is under /api on it). Each region's Postgres is its
 * own URL; locally the two regions are two databases on one server. Edge keys go through the edge Worker's admin door
 * when EDGE_ADMIN_URL and EDGE_ADMIN_TOKEN are given (no Cloudflare token), else to Cloudflare KV when its three
 * settings are given, else to memory (local use only). The console mailer refuses to start in production.
 */
import pg from "pg";
import { createClient } from "@clickhouse/client";
import { mailerFromEnv } from "@nextanalytica/auth/mailers";
import { signInProviders, signupEmails } from "@nextanalytica/auth";
import { cloudflareEdgeKeys, MemoryEdgeKeys, workerEdgeKeys } from "@nextanalytica/platform/edge-keys";
import { masterKey } from "@nextanalytica/db/secrets";
import { adminEmails } from "./admin.ts";
import { installHosts } from "@nextanalytica/core/hosts";
import { createApi } from "./app.ts";
import { providersFromEnv } from "./sources.ts";
import type { ApiEe } from "./ee.ts";
import { billingEnforced } from "@nextanalytica/core/features";
import { captureError, flushErrors, initErrors } from "@nextanalytica/platform/errors";
import { checkEnv, describeEnv } from "@nextanalytica/platform/config";
import { loadEe } from "@nextanalytica/platform/ee";
import { scrubText } from "@nextanalytica/platform/logger";

// the error tracker (E2.8): SENTRY_DSN set, unexpected errors go there scrubbed; unset, nothing is sent
initErrors("api");
// settings checked before anything connects (E2.3): in production, every missing or wrong one is named at once
checkEnv("api");
// ee/ (billing, the ad and revenue sources, the Shopify app and the survey) when this install has it; without it every
// feature is open, billing's, the Shopify app's and the survey's routes aren't there and those sources and the survey
// are listed as available in the cloud
const ee = (await loadEe<ApiEe>("api")) ?? undefined;
console.log(JSON.stringify({ level: "info", msg: "starting", ...describeEnv("api") }));
process.on("unhandledRejection", e => { console.error(JSON.stringify({ level: "error", msg: "unhandled rejection", error: scrubText(String((e as Error)?.message ?? e)).slice(0, 300) })); captureError(e); });
process.on("uncaughtException", e => { console.error(JSON.stringify({ level: "error", msg: "uncaught exception", error: scrubText(e.message) })); captureError(e); void flushErrors(2000).finally(() => process.exit(1)); });

const env = (k: string, d?: string) => { const v = process.env[k] ?? d; if (v === undefined) throw new Error(`${k} is not set`); return v; };
const production = process.env.NODE_ENV === "production";
const port = Number(env("PORT", "8790"));
const publicUrl = new URL(env("PUBLIC_URL", `http://localhost:${port}`));
const pool = (url: string) => new pg.Pool({ connectionString: url, max: 10 });
// API_ROLE: `all` locally (one host), `global` on dash (no regional database), `region` on eu. or us. (one region)
const role = env("API_ROLE", "all");
if (!["all", "global", "region"].includes(role)) throw new Error(`API_ROLE must be all, global or region, not "${role}"`);
// the open regions (REGIONS, both locally): a region not listed has no database here and takes no projects
const open = role === "global" ? [] : env("REGIONS", "eu,us").split(",").map(r => r.trim());
if (role === "region" && open.length !== 1) throw new Error("API_ROLE=region serves one region: set REGIONS to eu or us");
const origin = (k: string) => process.env[k] ? new URL(process.env[k]!).origin : undefined;
const edgeAdmin = process.env.EDGE_ADMIN_URL && process.env.EDGE_ADMIN_TOKEN;
const cf = process.env.CF_ACCOUNT_ID && process.env.CF_KV_NAMESPACE && process.env.CF_KV_TOKEN;
if (production && ((!edgeAdmin && !cf) || !process.env.EDGE_VERIFY_TOKEN)) throw new Error("production needs the edge admin settings (or the Cloudflare KV settings) and EDGE_VERIFY_TOKEN");
if (production && role !== "global" && !process.env.MCP_SERVICE_TOKEN) throw new Error("production needs MCP_SERVICE_TOKEN on a regional API"); // and a mailer: mailerFromEnv refuses the console
const edge = edgeAdmin ? workerEdgeKeys({ url: process.env.EDGE_ADMIN_URL!, token: process.env.EDGE_ADMIN_TOKEN! })
  : cf ? cloudflareEdgeKeys({ accountId: process.env.CF_ACCOUNT_ID!, namespaceId: process.env.CF_KV_NAMESPACE!, token: process.env.CF_KV_TOKEN! }) : new MemoryEdgeKeys();

const { app } = createApi({
  publicUrl,
  role: role as "all" | "global" | "region",
  // dash, and each region's host (APP_URL, EU_URL, US_URL); unset locally, where everything is one host
  hosts: { app: origin("APP_URL"), eu: origin("EU_URL"), us: origin("US_URL") },
  // the regional APIs inside the network, for Admin on dash (REGION_API_EU, REGION_API_US)
  regionApis: { eu: process.env.REGION_API_EU, us: process.env.REGION_API_US },
  global: pool(env("PG_GLOBAL_URL", "postgres://app_api:dev-only@127.0.0.1:15432/na_global")),
  regions: {
    ...(open.includes("eu") && { eu: pool(env("PG_EU_URL", "postgres://app_api:dev-only@127.0.0.1:15432/na_eu")) }),
    ...(open.includes("us") && { us: pool(env("PG_US_URL", "postgres://app_api:dev-only@127.0.0.1:15432/na_us")) }),
  },
  edge,
  mailer: mailerFromEnv(),
  ch: { // the screens' reader: reads only, 10 s a query (§12, E4.7)
    ...(open.includes("eu") && { eu: createClient({ url: env("CLICKHOUSE_EU_READ_URL", "http://na_report:dev-only@127.0.0.1:18123/nextanalytica") }) }),
    ...(open.includes("us") && { us: createClient({ url: env("CLICKHOUSE_US_READ_URL", "http://na_report:dev-only@127.0.0.1:18123/nextanalytica_us") }) }),
  },
  origins: env("WEB_ORIGINS", "").split(",").filter(Boolean),
  edgeToken: process.env.EDGE_VERIFY_TOKEN,
  mcpToken: process.env.MCP_SERVICE_TOKEN,
  cookieDomain: process.env.COOKIE_DOMAIN,
  sourceProviders: providersFromEnv(),
  signInProviders: signInProviders(),
  runner: { master: masterKey() }, // SECRETS_KEY; required in production
  metricsToken: process.env.METRICS_TOKEN,
  adminEmails: adminEmails(),
  signupEmails: signupEmails(process.env),
  install: installHosts(process.env), // TAG_HOST, MCP_URL, APP_URL: a self-host's own addresses; a bad one stops the start
  siteUrl: process.env.SITE_URL ? new URL(process.env.SITE_URL) : undefined,
  ee, // its payment provider from STRIPE_BILLING_*: all four set, or billing is closed (billing design 2026-11-30); the Shopify app reads SHOPIFY_APPS
  billingEnforce: billingEnforced(process.env), // BILLING_ENFORCE=on; checkEnv refuses it without the provider
  published: { tagPackage: process.env.TAG_PACKAGE_PUBLISHED === "1", wizard: process.env.TAG_WIZARD_PUBLISHED === "1" },
});
app.listen(port, () => console.log(`nextanalytica App API: ${new URL("/api", publicUrl).href}`));
