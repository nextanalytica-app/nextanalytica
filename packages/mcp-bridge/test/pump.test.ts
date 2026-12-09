import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { pump } from "../src/pump.ts";
import { explainRemoteError, remoteTransport } from "../src/remote.ts";
import { startFixture, type Fixture } from "./fixtures/server.ts";

let fx: Fixture | undefined;
afterEach(async () => { await fx?.close(); fx = undefined; });

async function agentThrough(url: URL, key?: string) {
  const [toAgent, toBridge] = InMemoryTransport.createLinkedPair();
  void pump(toBridge, remoteTransport(url, { key }), { explain: e => explainRemoteError(e, { url, key: !!key }) });
  const client = new Client({ name: "agent", version: "1" });
  return { client, connecting: client.connect(toAgent) };
}

describe("the pump", () => {
  it("passes the server's tools and instructions through", async () => {
    fx = await startFixture();
    const { client, connecting } = await agentThrough(fx.url);
    await connecting;
    expect((await client.listTools()).tools.map(t => t.name).sort()).toEqual(["echo", "list_projects"]);
    expect(client.getInstructions()).toBe("fixture instructions");
  });
  it("a tool call and its answer pass both ways", async () => {
    fx = await startFixture();
    const { client, connecting } = await agentThrough(fx.url);
    await connecting;
    const r = await client.callTool({ name: "echo", arguments: { text: "hi" } });
    expect((r.content as { text: string }[])[0]!.text).toBe("hi");
  });
  it("sends the key as a Bearer header and our User-Agent", async () => {
    fx = await startFixture({ key: "na_key_test" });
    const { client, connecting } = await agentThrough(fx.url, "na_key_test");
    await connecting;
    await client.listTools();
    expect(fx.seenUserAgents[0]).toMatch(/^nextanalytica-mcp\/\d/);
  });
  it("a wrong key is refused, in words that name NEXTANALYTICA_KEY", async () => {
    fx = await startFixture({ key: "na_key_right" });
    const { connecting } = await agentThrough(fx.url, "na_key_wrong");
    await expect(connecting).rejects.toThrow(/NEXTANALYTICA_KEY/);
  });
});
