/**
 * `mcp-analytics`: for an MCP server, which SDK it uses (from package.json) and the lines to add to its code.
 * Pure: it never edits the developer's source files; the CLI installs the package and prints the snippet.
 */
export const MCP_PACKAGE = "@nextanalytica/mcp-analytics";

type Pkg = { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

export function mcpAnalyticsPlan(pkg: Pkg): { sdk: "v1" | "v2" } | { sdk: null; message: string } {
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  if ("@modelcontextprotocol/server" in deps) return { sdk: "v2" };
  if ("@modelcontextprotocol/sdk" in deps) return { sdk: "v1" };
  return { sdk: null, message: "No MCP server here: @modelcontextprotocol/sdk or @modelcontextprotocol/server isn't in package.json." };
}

/** Said after the snippet: why `serverVersion` is there. */
export const VERSION_NOTE = "Your agent compares releases by serverVersion, so set it to your server's own version.";

export function snippet(sdk: "v1" | "v2"): string {
  const create = [
    `const analytics = createMcpAnalytics({`,
    `  key: process.env.NEXTANALYTICA_SERVER_KEY!,`,
    `  server: "my-server",`,
    `  serverVersion: "1.0.0", // your server's own version`,
    `});`,
  ].join("\n");
  if (sdk === "v1") {
    return [
      `import { createMcpAnalytics } from "@nextanalytica/mcp-analytics";`,
      ``,
      create,
      `// ...after your first server.registerTool(...):`,
      `analytics.track(server);`,
    ].join("\n");
  }
  return [
    `import { McpServer } from "@modelcontextprotocol/server";`,
    `import { createMcpAnalytics } from "@nextanalytica/mcp-analytics";`,
    ``,
    create,
    `const server = analytics.track(new McpServer({ name: "my-server", version: "1.0.0" })); // before or after registering tools`,
  ].join("\n");
}
