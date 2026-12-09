/**
 * A session opened with an ended agent key: one tool, reconnect, and the same words for any other tool a client still
 * calls from the list it read before the key ended (it never lists again), never the SDK's bare "Tool … not found".
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { endedServer, isBridge, reconnectText, unknownKeyWords } from "../src/ended.js";

const mcpUrl = new URL("https://mcp.example.test/mcp");

async function connect() {
  const server = endedServer({ why: "revoked", at: new Date("2026-11-18T10:00:00Z") }, mcpUrl);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "claude-code", version: "2.1.0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}
const textOf = (r: Record<string, unknown>) => (r.content as { type: string; text: string }[]).map(c => c.text).join("\n");

describe("ended key session", () => {
  it("lists reconnect only, and reconnect tells the agent how to sign in", async () => {
    const client = await connect();
    expect((await client.listTools()).tools.map(t => t.name)).toEqual(["reconnect"]);
    const r = await client.callTool({ name: "reconnect", arguments: {} });
    expect(r.isError).toBeFalsy();
    expect(textOf(r)).toContain("revoked in Site > For developers > Keys on 2026-11-18");
    expect(textOf(r)).toContain(`claude mcp add --transport http nextanalytica ${mcpUrl.href}`);
  });

  it("a tool from before the key ended answers with the same words, as an error, not 'Tool not found'", async () => {
    const client = await connect();
    const r = await client.callTool({ name: "get_person", arguments: { project: "shop.example", id: "u_42" } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("claude mcp remove nextanalytica");
    expect(textOf(r)).not.toMatch(/not found/i);
  });
});

describe("the npm bridge (User-Agent nextanalytica-mcp/…)", () => {
  const ended = { why: "expired" as const, at: new Date("2026-11-18T10:00:00Z") };
  it("is told by its User-Agent", () => {
    expect(isBridge("nextanalytica-mcp/0.1.0")).toBe(true);
    expect(isBridge("claude-code/2.1.0")).toBe(false);
    expect(isBridge(undefined)).toBe(false);
  });
  it("an ended key: make a new one and set NEXTANALYTICA_KEY, no claude mcp lines", () => {
    const t = reconnectText(ended, mcpUrl, { bridge: true });
    expect(t).toContain("expired on 2026-11-18");
    expect(t).toContain("NEXTANALYTICA_KEY");
    expect(t).toContain("Site > For developers > Keys");
    expect(t).not.toContain("claude mcp");
  });
  it("without the bridge, the words stay as they were", () => {
    expect(reconnectText(ended, mcpUrl)).toContain("claude mcp add --transport http nextanalytica");
  });
  it("an unknown key: the bridge's words name NEXTANALYTICA_KEY, others keep the Authorization header advice", () => {
    expect(unknownKeyWords(true)).toBe("This isn't a nextanalytica key. Make one in Site > For developers > Keys and set it as NEXTANALYTICA_KEY, or remove NEXTANALYTICA_KEY to sign in in the browser.");
    expect(unknownKeyWords(false)).toBe("This isn't a nextanalytica key. Remove the Authorization header from your nextanalytica server to sign in instead.");
  });
});
