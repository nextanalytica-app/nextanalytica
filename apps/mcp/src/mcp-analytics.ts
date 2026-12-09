import { createMcpAnalytics, type McpAnalytics } from "@nextanalytica/mcp-analytics";

// The SDK's rule for a release label (packages/mcp-analytics record.ts): it drops any other serverVersion.
const RELEASE_LABEL = /^(?!marker:)[A-Za-z0-9._:+/@-]{1,80}$/;
const FALLBACK_VERSION = "0.1.0";

/**
 * Our own server records its tool calls with the SDK it ships to others. Off (undefined) unless NA_MCP_ANALYTICS_KEY is
 * set; NA_MCP_ANALYTICS_URL defaults to the cloud's `POST /m`.
 */
export function analyticsFrom(env: Record<string, string | undefined>, fetch?: typeof globalThis.fetch): McpAnalytics | undefined {
  const key = env.NA_MCP_ANALYTICS_KEY;
  if (!key) return undefined;
  // the deploy's release (RELEASE, as the error tracker reads it), else the version buildServer gives its ToolServer (tools.ts)
  const serverVersion = env.RELEASE && RELEASE_LABEL.test(env.RELEASE) ? env.RELEASE : FALLBACK_VERSION;
  return createMcpAnalytics({ key, endpoint: env.NA_MCP_ANALYTICS_URL || "https://t.nextanalytica.app/m", server: "nextanalytica", serverVersion, fetch });
}
