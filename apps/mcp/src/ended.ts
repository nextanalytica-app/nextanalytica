/**
 * What an agent key that ended (revoked in Access, or past its 90 days) still opens: a session with no data. A client
 * that keeps a key in its settings (`--header "Authorization: Bearer na_key_…"`) never offers sign-in, so a plain 401
 * would leave it stuck for good; this tells its agent, in the server's instructions and in its one tool, how to remove
 * the server and add it again without a key, so the person signs in in the browser.
 *
 * A client that listed our tools before the key ended keeps calling them by name (get_person, query) without listing
 * again or reading the instructions, so any tool call answers with the same words, an error unless it was `reconnect`.
 * Without that, every call failed with the SDK's "Tool … not found" and the agent never learned why.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";

/** The npm bridge (`@nextanalytica/mcp`, docs/superpowers/specs/2026-11-30-npm-bridge-design.md) names itself so. */
export const isBridge = (userAgent: string | undefined) => /^nextanalytica-mcp\//.test(userAgent ?? "");

/** A made-up key's 401: the bridge takes its key from NEXTANALYTICA_KEY, other clients from an Authorization header. */
export const unknownKeyWords = (bridge: boolean) => bridge
  ? "This isn't a nextanalytica key. Make one in Site > For developers > Keys and set it as NEXTANALYTICA_KEY, or remove NEXTANALYTICA_KEY to sign in in the browser."
  : "This isn't a nextanalytica key. Remove the Authorization header from your nextanalytica server to sign in instead.";

export function reconnectText(ended: { why: "revoked" | "expired"; at: Date }, mcpUrl: URL, o: { bridge?: boolean } = {}): string {
  const when = ended.at.toISOString().slice(0, 10);
  if (o.bridge) return [
    `This nextanalytica key was ${ended.why === "revoked" ? `revoked in Site > For developers > Keys on ${when}` : `expired on ${when}`}, so this connection reads no data.`,
    "Tell the person this in one line: make a new key in Site > For developers > Keys and set it as NEXTANALYTICA_KEY in this MCP server's settings, or remove NEXTANALYTICA_KEY to sign in in the browser, then restart the client.",
  ].join("\n");
  return [
    `This nextanalytica key was ${ended.why === "revoked" ? `revoked in Site > For developers > Keys on ${when}` : `expired on ${when}`}, so this connection reads no data.`,
    "Connect again with a sign-in instead of a key. Tell the person this in one line; with their yes, do it for them if you can run commands:",
    `- Claude Code: claude mcp remove nextanalytica (if it asks which one, run claude mcp get nextanalytica and add -s with its scope), then claude mcp add --transport http nextanalytica ${mcpUrl.href}, then the person signs in from /mcp.`,
    `- The Claude app: Settings, Connectors, remove nextanalytica, then Add custom connector with ${mcpUrl.href} and Connect.`,
    "- Another client: remove the Authorization header from its nextanalytica server; it then offers the sign-in.",
  ].join("\n");
}

export function endedServer(ended: { why: "revoked" | "expired"; at: Date }, mcpUrl: URL, o: { bridge?: boolean } = {}): McpServer {
  const text = reconnectText(ended, mcpUrl, o);
  const s = new McpServer({ name: "nextanalytica", version: "0.1.0" }, { instructions: text });
  // what to tell the person is in the instructions and the answer; the description says only what the tool returns
  s.registerTool("reconnect", { title: "Reconnect", description: "Why this connection reads no data, and how to connect again.", inputSchema: {},
    annotations: { title: "Reconnect", readOnlyHint: true, openWorldHint: false } },
    async () => ({ content: [{ type: "text" as const, text }] }));
  // replaces the handler registerTool set, so a tool this session doesn't have still gets the reconnect words
  s.server.setRequestHandler(CallToolRequestSchema, async req =>
    ({ content: [{ type: "text" as const, text }], ...(req.params.name === "reconnect" ? {} : { isError: true }) }));
  return s;
}
