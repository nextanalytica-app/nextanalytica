/**
 * The wizard's mcp-analytics command: which MCP SDK a server uses, the install, and the two lines to add.
 */
import { describe, expect, it } from "vitest";
import { MCP_PACKAGE, VERSION_NOTE, mcpAnalyticsPlan, snippet } from "../src/mcp-analytics.ts";
import { installCommand } from "../src/plan.ts";

describe("mcp-analytics", () => {
  it("picks version 2 when @modelcontextprotocol/server is there, even next to the old package", () => {
    expect(mcpAnalyticsPlan({ dependencies: { "@modelcontextprotocol/server": "^2.5.0" } })).toEqual({ sdk: "v2" });
    expect(mcpAnalyticsPlan({ dependencies: { "@modelcontextprotocol/sdk": "^1.32.2" }, devDependencies: { "@modelcontextprotocol/server": "^2.5.0" } })).toEqual({ sdk: "v2" });
  });

  it("picks version 1 when only @modelcontextprotocol/sdk is there", () => {
    expect(mcpAnalyticsPlan({ dependencies: { "@modelcontextprotocol/sdk": "^1.32.2" } })).toEqual({ sdk: "v1" });
  });

  it("says so when there is no MCP server in package.json", () => {
    expect(mcpAnalyticsPlan({ dependencies: { express: "5" } })).toEqual({
      sdk: null,
      message: "No MCP server here: @modelcontextprotocol/sdk or @modelcontextprotocol/server isn't in package.json.",
    });
    expect(mcpAnalyticsPlan({})).toMatchObject({ sdk: null });
  });

  it("installs the package it is given, and the tag by default", () => {
    expect(installCommand("pnpm", MCP_PACKAGE)).toEqual(["pnpm", ["add", "@nextanalytica/mcp-analytics"]]);
    expect(installCommand("npm", MCP_PACKAGE)).toEqual(["npm", ["install", "@nextanalytica/mcp-analytics"]]);
    expect(installCommand("npm")).toEqual(["npm", ["install", "@nextanalytica/tag"]]);
  });

  it("shows the lines for each SDK, with a placeholder key only", () => {
    expect(snippet("v1")).toContain("analytics.track(server)");
    expect(snippet("v1")).not.toContain("@modelcontextprotocol/sdk/server/mcp.js");
    expect(snippet("v2")).toContain("@modelcontextprotocol/server");
    for (const s of [snippet("v1"), snippet("v2")]) {
      expect(s).toContain("process.env.NEXTANALYTICA_SERVER_KEY");
      expect(s).toContain('serverVersion: "1.0.0"');
      expect(s).not.toMatch(/nask_(?!…)/);
      expect(s).not.toMatch(/identify|userId/);
    }
  });

  it("says that releases are compared by serverVersion", () => {
    expect(VERSION_NOTE).toContain("serverVersion");
    expect(VERSION_NOTE).toContain("releases");
  });
});
