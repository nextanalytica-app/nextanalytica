/**
 * Connects the person's agents to the MCP server after the tag is in: by the agent's own command where it has one
 * (Claude Code, Codex, VS Code), by its config file where it doesn't (Cursor). No key goes in any of them: each agent
 * signs in by itself in the browser. The Claude app has no command and no file: its connector is added by hand.
 */
export interface Agent { key: "claude-code" | "codex" | "cursor" | "vscode"; name: string; then: string; run?: [string, string[]]; file?: string;
  /** The agent's own command that succeeds when it has a server named nextanalytica already. */
  check?: [string, string[]] }

/** `has`: whether a command is on the PATH; `cursor`: whether Cursor's folder (~/.cursor) is there. */
export function agentsFound(mcpUrl: string, o: { has: (cmd: string) => boolean; cursor: boolean }): Agent[] {
  const all: (Agent | false)[] = [
    o.has("claude") && { key: "claude-code", name: "Claude Code", run: ["claude", ["mcp", "add", "--scope", "user", "--transport", "http", "nextanalytica", mcpUrl]], check: ["claude", ["mcp", "get", "nextanalytica"]], then: "In Claude Code, run /mcp and sign in to nextanalytica." },
    o.has("codex") && { key: "codex", name: "Codex", run: ["codex", ["mcp", "add", "nextanalytica", "--url", mcpUrl]], check: ["codex", ["mcp", "get", "nextanalytica"]], then: "Codex opens your browser to sign in right away." },
    o.cursor && { key: "cursor", name: "Cursor", file: ".cursor/mcp.json", then: "Cursor asks you to sign in when it first uses nextanalytica (Settings, MCP)." },
    o.has("code") && { key: "vscode", name: "VS Code", run: ["code", ["--add-mcp", JSON.stringify({ name: "nextanalytica", type: "http", url: mcpUrl })]], then: "In VS Code, start it in agent mode and sign in when it asks." },
  ];
  return all.filter((a): a is Agent => !!a);
}

/** Cursor's mcp.json with the server added; null when the file there isn't the JSON object Cursor writes (left alone). */
export function cursorConfig(text: string | null, mcpUrl: string): string | null {
  let c: { mcpServers?: Record<string, unknown> };
  try { c = text?.trim() ? JSON.parse(text) : {}; } catch { return null; }
  if (!c || typeof c !== "object" || Array.isArray(c) || (c.mcpServers !== undefined && (typeof c.mcpServers !== "object" || c.mcpServers === null || Array.isArray(c.mcpServers)))) return null;
  return JSON.stringify({ ...c, mcpServers: { ...c.mcpServers, nextanalytica: { url: mcpUrl } } }, null, 2) + "\n";
}

/** Whether Cursor's mcp.json names a nextanalytica server already. */
export function cursorHas(text: string | null): boolean {
  try { return !!(JSON.parse(text ?? "{}") as { mcpServers?: Record<string, unknown> })?.mcpServers?.nextanalytica; } catch { return false; }
}

/** What to do in an agent the wizard can't reach (the Claude app, or any other). */
export const BY_HAND = (mcpUrl: string) => `Add this address to your agent as a remote MCP server named nextanalytica: ${mcpUrl}\nIn the Claude app: Settings, Connectors, Add custom connector.`;
export const FIRST_ASK = "Then ask your agent: \"Check my nextanalytica setup and tell me what's next.\"";
