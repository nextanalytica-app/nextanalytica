/**
 * The view's side of MCP Apps (spec 2026-01-26), by hand: JSON-RPC 2.0 over postMessage with the host window. The
 * view asks `ui/initialize`, says `ui/notifications/initialized`, then hears the tool's input and result and can call
 * tools through the host. Only messages from the host window count.
 */
type Json = Record<string, unknown>;
type Msg = { jsonrpc?: string; id?: number | string; method?: string; params?: Json; result?: unknown; error?: { code?: number; message?: string } };
export type HostContext = {
  theme?: "light" | "dark";
  styles?: { variables?: Record<string, string>; css?: { fonts?: string } };
  displayMode?: string;
  availableDisplayModes?: string[];
};
export type ToolResult = { content?: { type: string; text?: string }[]; isError?: boolean };

const PROTOCOL = "2026-01-26";

export class Host {
  private next = 1;
  private pending = new Map<number, { ok: (r: unknown) => void; fail: (e: Error) => void; timer: ReturnType<typeof setTimeout> | undefined }>();
  private on: Record<string, (params: Json) => void> = {};
  private lastHeight = -1;

  constructor(win: Window, private parent: Window, private timeoutMs = 20_000) {
    win.addEventListener("message", e => this.receive(e as MessageEvent));
  }

  /** No timeout: a slow host answers late, and the view must still say `initialized` then. */
  async init(): Promise<HostContext> {
    const r = await this.request("ui/initialize", {
      appInfo: { name: "nextanalytica-chart", version: "1.0.0" },
      appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] },
      protocolVersion: PROTOCOL,
    }, 0) as { hostContext?: HostContext } | undefined;
    this.send({ method: "ui/notifications/initialized", params: {} });
    return r?.hostContext ?? {};
  }
  onToolInput(cb: (args: Json) => void) { this.on["ui/notifications/tool-input"] = p => cb((p.arguments as Json | undefined) ?? {}); }
  onToolResult(cb: (r: ToolResult) => void) { this.on["ui/notifications/tool-result"] = p => cb(p as ToolResult); }
  onCancelled(cb: () => void) { this.on["ui/notifications/tool-cancelled"] = () => cb(); }
  onContext(cb: (c: HostContext) => void) { this.on["ui/notifications/host-context-changed"] = p => cb(p as HostContext); }

  callTool(name: string, args: Json): Promise<ToolResult> {
    return this.request("tools/call", { name, arguments: args }) as Promise<ToolResult>;
  }
  /** Tells the agent what the person sees; each call replaces the last. A refusal or silence is ignored: the picture matters more. */
  async updateContext(text: string): Promise<void> {
    try { await this.request("ui/update-model-context", { content: [{ type: "text", text }] }); } catch { /* ignored */ }
  }
  /** The page's height, so the host sizes the frame to it; the same height again says nothing. */
  size(height: number): void {
    if (height === this.lastHeight) return;
    this.lastHeight = height;
    this.send({ method: "ui/notifications/size-changed", params: { height } });
  }
  /** Asks for full screen (or back inline); the host answers with the mode it applied. */
  async fullscreen(on = true): Promise<string | undefined> {
    const r = await this.request("ui/request-display-mode", { mode: on ? "fullscreen" : "inline" }) as { mode?: string } | undefined;
    return r?.mode;
  }

  private send(m: Msg) { this.parent.postMessage({ jsonrpc: "2.0", ...m }, "*"); }
  /** `timeoutMs` 0 waits for as long as the host takes. */
  private request(method: string, params: Json, timeoutMs = this.timeoutMs): Promise<unknown> {
    const id = this.next++;
    return new Promise((ok, fail) => {
      const timer = timeoutMs > 0 ? setTimeout(() => { this.pending.delete(id); fail(new Error("The host did not answer in time.")); }, timeoutMs) : undefined;
      this.pending.set(id, { ok, fail, timer });
      this.send({ id, method, params });
    });
  }
  private receive(e: MessageEvent) {
    if (e.source !== this.parent) return;
    const m = e.data as Msg;
    if (!m || typeof m !== "object" || m.jsonrpc !== "2.0") return;
    if (m.method === undefined) {
      const p = typeof m.id === "number" ? this.pending.get(m.id) : undefined;
      if (!p) return;
      this.pending.delete(m.id as number);
      clearTimeout(p.timer);
      if (m.error) p.fail(new Error(m.error.message || "The host refused."));
      else p.ok(m.result);
      return;
    }
    if (m.id !== undefined) {
      // requests from the host: teardown and ping need nothing from the view but an answer
      if (m.method === "ui/resource-teardown" || m.method === "ping") this.send({ id: m.id, result: {} });
      else this.send({ id: m.id, error: { code: -32601, message: `Unknown method ${m.method}` } });
      return;
    }
    this.on[m.method]?.(m.params ?? {});
  }
}
