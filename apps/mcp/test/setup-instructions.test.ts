/** What the agent is told at initialize: the setup instructions when needsSetup says so, and the normal ones if it can't tell. */
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OUR_HOSTS, type InstallHosts } from "@nextanalytica/core/hosts";
import { createApp } from "../src/app.ts";
import { DevMailer } from "../src/oauth/signin.ts";
import { Store } from "../src/store.ts";

const open: Server[] = [];
afterEach(() => { for (const s of open.splice(0)) { s.closeAllConnections(); s.close(); } vi.restoreAllMocks(); });
const pool = { query: async () => ({ rows: [], rowCount: 1 }) } as unknown as pg.Pool;

async function instructions(o: { wizard?: boolean; install?: InstallHosts } = {}) {
  const { app } = createApp({ store: new Store(pool, {}), ch: {}, global: pool, publicUrl: new URL("http://127.0.0.1:1"), mailer: new DevMailer(true), devTokens: new Map([["t", "member-1"]]), ...o });
  const s: Server = await new Promise(r => { const x = app.listen(0, "127.0.0.1", () => r(x)); });
  open.push(s);
  const res = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/mcp`, { method: "POST",
    headers: { authorization: "Bearer t", "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } } }) });
  expect(res.status).toBe(200);
  const text = await res.text();
  return JSON.parse(text.match(/data: (.*)/)?.[1] ?? text).result.instructions as string;
}

describe("setup instructions reach the agent", () => {
  it("when the member needs setup, initialize carries them, with this server's address", async () => {
    vi.spyOn(Store.prototype, "needsSetup").mockResolvedValue(true);
    const text = await instructions();
    expect(text).toContain("create_project");
    expect(text).toContain("dev_report");
    expect(text).toContain("check_release");
    expect(text).toContain("http://127.0.0.1:1/mcp");
    expect(text).not.toMatch(/wizard/);
  });

  it("they name the wizard only when the server is told it is published (TAG_WIZARD_PUBLISHED)", async () => {
    vi.spyOn(Store.prototype, "needsSetup").mockResolvedValue(true);
    expect(await instructions({ wizard: true })).toMatch(/wizard command/);
  });

  it("when it can't tell, the call still works with the normal instructions, and the error is logged once", async () => {
    vi.spyOn(Store.prototype, "needsSetup").mockRejectedValue(new Error("db down"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const text = await instructions();
    expect(text).toMatch(/^nextanalytica holds this person's web analytics/);
    expect(text).toContain("When the person says something is broken, call dev_report; after a deploy, call check_release.");
    expect(log).toHaveBeenCalledTimes(1);
  });

  const own: InstallHosts = { selfHosted: true, tag: "https://t.example.com", tagHost: "t.example.com", mcp: "https://mcp.example.com/mcp", app: "https://example.com" };
  it("a self-host's instructions, set up or not, don't name React Native or Expo; the cloud's still do", async () => {
    vi.spyOn(Store.prototype, "needsSetup").mockResolvedValue(true);
    expect(await instructions({ install: own })).not.toMatch(/React Native|Expo|add_app/);
    expect(await instructions({ install: OUR_HOSTS })).toMatch(/React Native/);
    vi.spyOn(Store.prototype, "needsSetup").mockResolvedValue(false);
    expect(await instructions({ install: own })).not.toMatch(/React Native|Expo|add_app/);
    expect(await instructions()).toContain("A React Native app is registered with add_app");
  });
});
