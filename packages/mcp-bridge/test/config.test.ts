import { describe, expect, it } from "vitest";
import { configDir, serverUrl, userAgent, VERSION } from "../src/config.ts";

describe("config", () => {
  it("uses our address unless NEXTANALYTICA_MCP_URL names another, http only on this computer", () => {
    expect(serverUrl({}).href).toBe("https://mcp.nextanalytica.app/mcp");
    expect(serverUrl({ NEXTANALYTICA_MCP_URL: "http://127.0.0.1:8787/mcp" }).href).toBe("http://127.0.0.1:8787/mcp");
    expect(serverUrl({ NEXTANALYTICA_MCP_URL: "http://localhost:8787/mcp" }).href).toBe("http://localhost:8787/mcp");
    expect(() => serverUrl({ NEXTANALYTICA_MCP_URL: "http://example.com/mcp" })).toThrow(/https/);
    expect(() => serverUrl({ NEXTANALYTICA_MCP_URL: "not a url" })).toThrow(/NEXTANALYTICA_MCP_URL/);
  });
  it("keeps the sign-in in the person's config folder", () => {
    expect(configDir({ XDG_CONFIG_HOME: "/x" }, "linux", "/h")).toBe("/x/nextanalytica");
    expect(configDir({}, "darwin", "/h")).toBe("/h/.config/nextanalytica");
    expect(configDir({}, "linux", "/h")).toBe("/h/.config/nextanalytica");
    expect(configDir({ APPDATA: "C:\\A" }, "win32", "C:\\h")).toMatch(/A[\\/]nextanalytica$/);
  });
  it("names itself with the package's version", () => {
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+/);
    expect(userAgent()).toBe(`nextanalytica-mcp/${VERSION}`);
  });
});
