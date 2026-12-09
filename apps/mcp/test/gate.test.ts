/**
 * The tool-call gate at the transport (gate.ts), with a real McpServer behind it and a transport driven by hand: what
 * the server hears, and what goes back out, when calls wait, finish, are cancelled or the caller hangs up.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import { slots } from "../src/app.ts";
import { gateToolCalls } from "../src/gate.ts";

/** A transport the test feeds and reads: `deliver` is a message from the client, `sent` what went back. */
function wire() {
  const sent: JSONRPCMessage[] = [];
  const t: Transport & { deliver(m: JSONRPCMessage): void; hangUp(): void } = {
    start: async () => {},
    close: async () => { t.onclose?.(); },
    send: async m => { sent.push(m); },
    deliver: m => t.onmessage?.(m),
    hangUp: () => t.onclose?.(),
  };
  return { t, sent };
}

/** A server with one tool that runs until the test lets it finish; counts how many started and finished. */
async function setup(max = 2) {
  const { t, sent } = wire();
  const server = new McpServer({ name: "t", version: "1" });
  let started = 0, finished = 0, closedSeen = false;
  const go: (() => void)[] = [];
  server.registerTool("work", { inputSchema: {} }, async () => {
    started++;
    await new Promise<void>(r => go.push(r));
    finished++;
    return { content: [{ type: "text" as const, text: "done" }] };
  });
  server.server.onclose = () => { closedSeen = true; };
  const take = slots(max);
  await server.connect(gateToolCalls(t, signal => take("m", signal)));
  return {
    t, sent, server,
    started: () => started, finished: () => finished, closed: () => closedSeen,
    finishAll: async () => { go.splice(0).forEach(f => f()); await tick(); },
  };
}
const tick = () => new Promise(r => setTimeout(r, 10));
const call = (id: number, name = "work") => ({ jsonrpc: "2.0" as const, id, method: "tools/call", params: { name, arguments: {} } });
const cancel = (id: number) => ({ jsonrpc: "2.0" as const, method: "notifications/cancelled", params: { requestId: id } });
const ids = (sent: JSONRPCMessage[]) => sent.map(m => (m as { id?: number }).id).filter(x => x !== undefined);

describe("the tool-call gate", () => {
  it("lets `max` calls run at once, the rest after, and answers every one", async () => {
    const s = await setup(2);
    for (let i = 1; i <= 5; i++) s.t.deliver(call(i));
    await tick();
    expect(s.started()).toBe(2);
    for (let i = 0; i < 5 && s.finished() < 5; i++) await s.finishAll();
    expect(s.finished()).toBe(5);
    expect(ids(s.sent).sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it("passes other requests straight through", async () => {
    const s = await setup(1);
    s.t.deliver(call(1));
    s.t.deliver({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    await tick();
    expect(ids(s.sent)).toEqual([2]);
    await s.finishAll();
    expect(ids(s.sent)).toEqual([2, 1]);
  });

  it("on a hang-up: waiting calls never start, running ones finish unanswered, and only then does the server hear of it", async () => {
    const s = await setup(2);
    for (let i = 1; i <= 4; i++) s.t.deliver(call(i));
    await tick();
    s.t.hangUp();
    await tick();
    expect(s.closed()).toBe(false); // two calls are still running
    await s.finishAll();
    expect(s.finished()).toBe(2);
    expect(s.started()).toBe(2);
    expect(s.sent).toEqual([]);
    expect(s.closed()).toBe(true);
  });

  it("a hang-up with nothing running reaches the server at once", async () => {
    const s = await setup(2);
    s.t.hangUp();
    expect(s.closed()).toBe(true);
  });

  it("a cancelled call: waiting, it never starts; running, it finishes unanswered and frees its slot", async () => {
    const s = await setup(1);
    s.t.deliver(call(1));
    s.t.deliver(call(2));
    await tick();
    s.t.deliver(cancel(2)); // waiting
    s.t.deliver(cancel(1)); // running
    await s.finishAll();
    expect(s.started()).toBe(1);
    expect(s.sent).toEqual([]);
    s.t.deliver(call(3)); // the slot is free again
    await tick();
    expect(s.started()).toBe(2);
    await s.finishAll();
    expect(ids(s.sent)).toEqual([3]);
  });
});
