/**
 * The server's own instructions and tool list, as an agent sees them after `tools/list`, for the public MCP brief
 * (apps/web/src/lib/site.ts → /mcp.md). The web build doesn't load this package, so the list is saved as JSON in the
 * web app (`pnpm --filter @nextanalytica/mcp tools:list`), and a test fails when the two drift apart (that test is in
 * ee/, where the run tools and the survey's tool are).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpFeatures } from "./ee.ts";
import { buildServer, type Deps } from "./tools.ts";

/** One argument of a tool, from its input schema: for the docs' MCP tools reference. */
export interface ToolArg { name: string; type: string; required: boolean; description: string }

type Schema = { type?: string | string[]; enum?: unknown[]; items?: Schema; anyOf?: Schema[]; description?: string };
const typeOf = (s: Schema): string =>
  s.enum ? s.enum.map(v => JSON.stringify(v)).join(" | ")
  : s.anyOf ? [...new Set(s.anyOf.map(typeOf))].join(" | ")
  : s.type === "array" ? `${s.items ? typeOf(s.items) : "any"}[]`
  : Array.isArray(s.type) ? s.type.join(" | ") : s.type ?? "any";
const argsOf = (schema?: { properties?: Record<string, Schema>; required?: string[] }): ToolArg[] =>
  Object.entries(schema?.properties ?? {}).map(([name, p]) => ({ name, type: typeOf(p), required: (schema?.required ?? []).includes(name), description: p.description ?? "" }));

export interface ToolListing {
  instructions: string;
  tools: { name: string; title: string; description: string; readOnly: boolean; destructive: boolean; args: ToolArg[] }[];
}

/** Where the web app keeps its copy, from the repo root. */
export const TOOL_LIST_PATH = "apps/web/src/lib/mcp-tools.json";

/**
 * Builds the server with nothing behind it (listing tools touches no store or database) and asks it. `ee`: what ee/
 * adds; the saved list is the cloud's, listed with it.
 */
export async function toolListing(ee?: McpFeatures): Promise<ToolListing> {
  const nothing = new Proxy({}, { get: () => async () => undefined });
  const server = buildServer({ store: nothing, ch: {}, memberId: "tool-list", tagPackage: false, ee } as unknown as Deps);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "tool-list", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const { tools } = await client.listTools();
    return {
      instructions: client.getInstructions() ?? "",
      tools: tools.map(t => ({ name: t.name, title: t.title ?? "", description: t.description ?? "", readOnly: t.annotations?.readOnlyHint === true,
        destructive: t.annotations?.readOnlyHint !== true && t.annotations?.destructiveHint === true,
        args: argsOf(t.inputSchema as { properties?: Record<string, Schema>; required?: string[] }) })),
    };
  } finally {
    await client.close();
    await server.close();
  }
}

export const toolListingJson = (l: ToolListing) => JSON.stringify(l, null, 2) + "\n";
