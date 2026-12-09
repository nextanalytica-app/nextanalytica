import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { BridgeAuth, ENDED } from "../src/auth.ts";
import { pump } from "../src/pump.ts";
import { explainRemoteError, remoteTransport } from "../src/remote.ts";
import { TokenStore } from "../src/store.ts";
import { startFixture, type Fixture } from "./fixtures/server.ts";
import { FixtureOAuth, mountOAuth } from "./fixtures/oauth.ts";

let fx: Fixture | undefined;
afterEach(async () => { await fx?.close(); fx = undefined; });

async function setup(accessTtlMs?: number) {
  const oauth = new FixtureOAuth(accessTtlMs);
  fx = await startFixture({ check: b => oauth.valid(b), mount: mountOAuth(oauth) });
  const dir = mkdtempSync(join(tmpdir(), "na-auth-"));
  return { oauth, url: fx.url, file: join(dir, "mcp-auth.json"), lockFile: join(dir, "mcp-auth.lock") };
}

/** Stands in for the person's browser: follows the auto-approved sign-in back to the loopback. */
function browser() {
  const opened: string[] = [];
  const open = (url: URL) => {
    opened.push(url.href);
    void (async () => { const r = await fetch(url, { redirect: "manual" }); await fetch(r.headers.get("location")!); })();
  };
  return { opened, open };
}

function bridge(s: Awaited<ReturnType<typeof setup>>, open: (u: URL) => void) {
  return new BridgeAuth({ store: new TokenStore(s.file, s.url), lockFile: s.lockFile, open, say: () => {} });
}

async function agent(url: URL, a: BridgeAuth) {
  const [toAgent, toBridge] = InMemoryTransport.createLinkedPair();
  const remote = remoteTransport(url, { auth: a, fetch: a.fetch });
  void pump(toBridge, remote, { explain: e => (e instanceof Error && e.message === ENDED ? ENDED : explainRemoteError(e, { url })) });
  const client = new Client({ name: "agent", version: "1" });
  await client.connect(toAgent);
  return client;
}

const echo = async (c: Client) => ((await c.callTool({ name: "echo", arguments: { text: "hi" } })).content as { text: string }[])[0]!.text;

describe("browser sign-in", () => {
  it("signs in once and keeps the tokens: a second bridge needs no browser", async () => {
    const s = await setup(), b = browser();
    const a1 = bridge(s, b.open);
    await a1.signIn(s.url); a1.started = true;
    expect(await echo(await agent(s.url, a1))).toBe("hi");
    const a2 = bridge(s, () => { throw new Error("no browser expected"); });
    await a2.signIn(s.url); a2.started = true;
    expect(await echo(await agent(s.url, a2))).toBe("hi");
    expect(b.opened).toHaveLength(1);
  });

  it("two bridges signing in at once open one browser", async () => {
    const s = await setup(), b = browser();
    const [a1, a2] = [bridge(s, b.open), bridge(s, b.open)];
    await Promise.all([a1.signIn(s.url), a2.signIn(s.url)]);
    a1.started = a2.started = true;
    expect(b.opened).toHaveLength(1);
    expect(await echo(await agent(s.url, a1))).toBe("hi");
    expect(await echo(await agent(s.url, a2))).toBe("hi");
  });

  it("two bridges refreshing at once keep the sign-in", async () => {
    const s = await setup(1000), b = browser();
    const a0 = bridge(s, b.open);
    await a0.signIn(s.url);
    await new Promise(r => setTimeout(r, 1100)); // the access token is past its lifetime
    const [a1, a2] = [bridge(s, b.open), bridge(s, b.open)];
    a1.started = a2.started = true;
    const [c1, c2] = await Promise.all([agent(s.url, a1), agent(s.url, a2)]);
    expect(await Promise.all([echo(c1), echo(c2)])).toEqual(["hi", "hi"]);
    expect(s.oauth.revoked.size).toBe(0);
    expect(s.oauth.refreshCalls).toBe(1);
  });

  it("a sign-in that ends mid-session doesn't open the browser", async () => {
    const s = await setup(), b = browser();
    const a = bridge(s, b.open);
    await a.signIn(s.url); a.started = true;
    const c = await agent(s.url, a);
    s.oauth.revokeAll();
    await expect(echo(c)).rejects.toThrow(/Restart your MCP client/);
    expect(b.opened).toHaveLength(1);
  });

  it("a taken port gets a new client", async () => {
    const s = await setup(), b = browser();
    const a1 = bridge(s, b.open);
    await a1.signIn(s.url);
    const store = new TokenStore(s.file, s.url), saved = store.read();
    const busy = createServer(); await new Promise<void>(r => busy.listen(saved.port, "127.0.0.1", () => r()));
    try {
      store.write({ ...saved, tokens: undefined }); // signed out, client and port kept
      const a2 = bridge(s, b.open);
      await a2.signIn(s.url);
      expect(store.read().port).not.toBe(saved.port);
      expect(s.oauth.registrations).toBe(2);
    } finally { busy.close(); }
  });

  it("a start-up refresh keeps the sign-in even when the stored port is taken: no browser, no new client", async () => {
    const s = await setup(1000), b = browser();
    await bridge(s, b.open).signIn(s.url);
    const store = new TokenStore(s.file, s.url), saved = store.read();
    await new Promise(r => setTimeout(r, 1100)); // the access token is past its lifetime
    const busy = createServer(); await new Promise<void>(r => busy.listen(saved.port, "127.0.0.1", () => r()));
    try {
      const a = bridge(s, () => { throw new Error("no browser expected"); });
      await a.signIn(s.url); a.started = true;
      expect(s.oauth.registrations).toBe(1);
      expect(s.oauth.refreshCalls).toBe(1);
      expect(store.read().port).toBe(saved.port);
      expect(await echo(await agent(s.url, a))).toBe("hi");
    } finally { busy.close(); }
  });

  it("a corrupt token file counts as signed out", async () => {
    const s = await setup(), b = browser();
    writeFileSync(s.file, "{");
    await bridge(s, b.open).signIn(s.url);
    expect(b.opened).toHaveLength(1);
  });
});
