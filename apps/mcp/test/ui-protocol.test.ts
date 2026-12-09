/** The chart view's side of MCP Apps (spec 2026-01-26), spoken by hand: JSON-RPC 2.0 over postMessage to the host. */
import { describe, expect, it, vi } from "vitest";
import { Host } from "../src/ui/protocol.ts";

type Msg = { jsonrpc: string; id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown };

function setup(timeoutMs?: number) {
  const win = new EventTarget();
  const sent: Msg[] = [];
  const parent = { postMessage: (m: Msg) => sent.push(m) };
  const host = new Host(win as unknown as Window, parent as unknown as Window, timeoutMs);
  const from = (data: unknown, source: unknown = parent) => win.dispatchEvent(Object.assign(new Event("message"), { data, source }));
  const reply = (id: number, result: unknown) => from({ jsonrpc: "2.0", id, result });
  return { host, sent, from, reply };
}

describe("Host", () => {
  it("initializes with appInfo, appCapabilities and the protocol version, then says initialized", async () => {
    const { host, sent, reply } = setup();
    const ctx = host.init();
    expect(sent[0]).toMatchObject({ jsonrpc: "2.0", method: "ui/initialize", params: { appInfo: { name: expect.any(String) }, appCapabilities: {}, protocolVersion: "2026-01-26" } });
    reply(sent[0]!.id!, { protocolVersion: "2026-01-26", hostContext: { theme: "dark", availableDisplayModes: ["inline", "fullscreen"] } });
    expect(await ctx).toMatchObject({ theme: "dark", availableDisplayModes: ["inline", "fullscreen"] });
    expect(sent[1]).toMatchObject({ jsonrpc: "2.0", method: "ui/notifications/initialized" });
    expect(sent[1]!.id).toBeUndefined();
  });

  it("hands tool input, tool results and context changes to their callbacks; ignores other windows", () => {
    const { host, from } = setup();
    const input = vi.fn(), result = vi.fn(), ctx = vi.fn();
    host.onToolInput(input); host.onToolResult(result); host.onContext(ctx);
    from({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { project: "p", spec: {} } } });
    from({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { content: [{ type: "text", text: "{}" }] } });
    from({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { theme: "light" } });
    from({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { project: "evil" } } }, {});
    expect(input).toHaveBeenCalledExactlyOnceWith({ project: "p", spec: {} });
    expect(result).toHaveBeenCalledWith({ content: [{ type: "text", text: "{}" }] });
    expect(ctx).toHaveBeenCalledWith({ theme: "light" });
  });

  it("calls a tool and resolves with its result; a JSON-RPC error rejects with its message", async () => {
    const { host, sent, from, reply } = setup();
    const ok = host.callTool("query", { project: "p", spec: { metrics: ["visits"] } });
    expect(sent[0]).toMatchObject({ method: "tools/call", params: { name: "query", arguments: { project: "p", spec: { metrics: ["visits"] } } } });
    reply(sent[0]!.id!, { content: [{ type: "text", text: "{}" }] });
    expect(await ok).toEqual({ content: [{ type: "text", text: "{}" }] });
    const bad = host.callTool("query", {});
    from({ jsonrpc: "2.0", id: sent[1]!.id, error: { code: -32000, message: "Not allowed" } });
    await expect(bad).rejects.toThrow("Not allowed");
  });

  it("initialize waits for a slow host however long it takes (no timeout)", async () => {
    vi.useFakeTimers();
    try {
      const { host, sent, reply } = setup(1000);
      const ctx = host.init();
      vi.advanceTimersByTime(60_000);
      reply(sent[0]!.id!, { protocolVersion: "2026-01-26", hostContext: { theme: "dark" } });
      expect(await ctx).toMatchObject({ theme: "dark" });
      expect(sent[1]).toMatchObject({ method: "ui/notifications/initialized" });
    } finally { vi.useRealTimers(); }
  });

  it("a request the host never answers fails after the timeout", async () => {
    vi.useFakeTimers();
    try {
      const { host } = setup(1000);
      const p = host.callTool("query", {});
      const caught = p.catch((e: Error) => e.message);
      vi.advanceTimersByTime(1001);
      expect(await caught).toMatch(/did not answer/);
    } finally { vi.useRealTimers(); }
  });

  it("answers teardown and ping, refuses an unknown request; reports its size and asks for full screen", async () => {
    const { host, sent, from, reply } = setup();
    from({ jsonrpc: "2.0", id: 7, method: "ui/resource-teardown", params: {} });
    expect(sent.at(-1)).toEqual({ jsonrpc: "2.0", id: 7, result: {} });
    from({ jsonrpc: "2.0", id: 8, method: "ping" });
    expect(sent.at(-1)).toEqual({ jsonrpc: "2.0", id: 8, result: {} });
    from({ jsonrpc: "2.0", id: 9, method: "ui/something-new" });
    expect(sent.at(-1)).toMatchObject({ id: 9, error: { code: -32601 } });
    host.size(321);
    expect(sent.at(-1)).toEqual({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: 321 } });
    const mode = host.fullscreen();
    expect(sent.at(-1)).toMatchObject({ method: "ui/request-display-mode", params: { mode: "fullscreen" } });
    reply(sent.at(-1)!.id!, { mode: "fullscreen" });
    expect(await mode).toBe("fullscreen");
  });

  it("updateContext posts ui/update-model-context with one text block; a refusal or silence is ignored", async () => {
    vi.useFakeTimers();
    try {
      const { host, sent, from } = setup(1000);
      const ok = host.updateContext("x");
      expect(sent[0]).toMatchObject({ jsonrpc: "2.0", method: "ui/update-model-context", params: { content: [{ type: "text", text: "x" }] } });
      expect(sent[0]!.params).toEqual({ content: [{ type: "text", text: "x" }] });
      from({ jsonrpc: "2.0", id: sent[0]!.id, result: {} });
      await expect(ok).resolves.toBeUndefined();
      const refused = host.updateContext("y");
      from({ jsonrpc: "2.0", id: sent[1]!.id, error: { code: -32000, message: "No" } });
      await expect(refused).resolves.toBeUndefined();
      const silent = host.updateContext("z");
      vi.advanceTimersByTime(1001);
      await expect(silent).resolves.toBeUndefined();
    } finally { vi.useRealTimers(); }
  });
});
