/**
 * The public MCP brief (/mcp.md) lists the tools from a JSON copy in the web app. The copy is the cloud's (a test in
 * ee/ holds it to the server with ee/); here, what a listing holds.
 */
import { describe, expect, it } from "vitest";
import { toolListing } from "../src/toollist.ts";

describe("the tool list for the public MCP brief", () => {
  it("has the server's instructions and every tool with a title and a description", async () => {
    const l = await toolListing();
    expect(l.instructions).toContain("get_context");
    expect(l.tools.length).toBeGreaterThan(10);
    for (const t of l.tools) expect(t.description, t.name).not.toBe("");
    for (const t of l.tools) expect(t.title, t.name).not.toBe("");
  });
  it("lists each tool's arguments: name, type, whether it's required, and what it is", async () => {
    const tag = (await toolListing()).tools.find(t => t.name === "get_tag")!;
    expect(tag.args.length).toBeGreaterThan(0);
    for (const a of tag.args) expect(a).toEqual({ name: expect.any(String), type: expect.any(String), required: expect.any(Boolean), description: expect.any(String) });
    expect(tag.args.some(a => a.required)).toBe(true);
    expect((await toolListing()).tools.find(t => t.name === "list_projects")!.args).toEqual([]);
  });
});
