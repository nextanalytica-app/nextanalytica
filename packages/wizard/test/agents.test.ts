/** Which agents the wizard connects and how: a command per agent, Cursor's config file, and no key in either. */
import { describe, expect, it } from "vitest";
import { agentsFound, cursorConfig, cursorHas } from "../src/agents.ts";

const MCP = "https://mcp.nextanalytica.app/mcp";

describe("connecting agents", () => {
  it("offers only the agents found on this computer, each with its own command", () => {
    expect(agentsFound(MCP, { has: () => false, cursor: false })).toEqual([]);
    const found = agentsFound(MCP, { has: c => c !== "codex", cursor: true });
    expect(found.map(a => a.key)).toEqual(["claude-code", "cursor", "vscode"]);
    expect(found[0]!.run).toEqual(["claude", ["mcp", "add", "--scope", "user", "--transport", "http", "nextanalytica", MCP]]);
    expect(found[2]!.run![1]).toEqual(["--add-mcp", `{"name":"nextanalytica","type":"http","url":"${MCP}"}`]);
    expect(agentsFound(MCP, { has: c => c === "codex", cursor: false })[0]!.run).toEqual(["codex", ["mcp", "add", "nextanalytica", "--url", MCP]]);
  });

  it("adds the server to Cursor's mcp.json and keeps what is there; leaves a file it can't read alone", () => {
    expect(JSON.parse(cursorConfig(null, MCP)!)).toEqual({ mcpServers: { nextanalytica: { url: MCP } } });
    const kept = JSON.parse(cursorConfig('{"mcpServers":{"other":{"command":"x"}},"more":1}', MCP)!);
    expect(kept).toEqual({ mcpServers: { other: { command: "x" }, nextanalytica: { url: MCP } }, more: 1 });
    expect(cursorConfig("{ not json", MCP)).toBeNull();
    expect(cursorConfig("[]", MCP)).toBeNull();
    expect(cursorConfig('{"mcpServers":[]}', MCP)).toBeNull();
  });

  it("knows a Cursor file that names nextanalytica already", () => {
    expect(cursorHas(JSON.stringify({ mcpServers: { nextanalytica: { url: MCP } } }))).toBe(true);
    expect(cursorHas(JSON.stringify({ mcpServers: { other: {} } }))).toBe(false);
    expect(cursorHas(null)).toBe(false);
    expect(cursorHas("not json")).toBe(false);
  });

  it("asks Claude Code and Codex by their own command whether they have it", () => {
    const found = agentsFound(MCP, { has: () => true, cursor: true });
    expect(found.find(a => a.key === "claude-code")!.check).toEqual(["claude", ["mcp", "get", "nextanalytica"]]);
    expect(found.find(a => a.key === "codex")!.check).toEqual(["codex", ["mcp", "get", "nextanalytica"]]);
    expect(found.find(a => a.key === "vscode")!.check).toBeUndefined();
  });
});
