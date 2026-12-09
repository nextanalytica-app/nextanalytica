/**
 * The chart view (spec 2026-11-20 charts): one self-contained HTML page a host that shows MCP Apps renders in a
 * sandboxed frame for `query`, and for `dev_report` and `check_release` (their errors as cards). Read once at import, relative to this file (the server runs from source).
 */
import { readFileSync } from "node:fs";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export const CHART_URI = "ui://nextanalytica/chart";
export const CHART_MIME = "text/html;profile=mcp-app";

const HTML = readFileSync(new URL("./ui/chart.html", import.meta.url), "utf8");

/** Resources are not wrapped by readOnly (access.ts), so every connection gets the chart. */
export function registerChart(server: McpServer): void {
  server.registerResource("chart", CHART_URI, { mimeType: CHART_MIME, description: "A chart of a query answer, or the errors of dev_report and check_release as cards, for hosts that show MCP Apps." },
    async () => ({ contents: [{ uri: CHART_URI, mimeType: CHART_MIME, text: HTML, _meta: { ui: { prefersBorder: true } } }] }));
}
