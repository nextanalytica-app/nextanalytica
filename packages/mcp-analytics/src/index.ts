/**
 * Analytics for an MCP server, read by the developer's own agent: which tools get called, how they end, how long they
 * take, which clients call them. A call's record holds the tool, the outcome, the duration, the argument keys and the
 * size of the result; never an argument value or result text. Records are queued and posted in batches, off the call's
 * path, to nextanalytica's `POST /m`.
 */
import { hook } from "./hooks.js";
import { buildCall, checkCall } from "./record.js";
import { createSender, VERSION } from "./sender.js";
import { clientOf, sessionOf } from "./session.js";
import { uuidv7 } from "./uuid.js";

export { VERSION };

export interface McpAnalyticsOptions {
  /** The project's server key (nask_…), from make_server_key or Settings. */
  key: string;
  /** Your MCP server's name, as reports show it (mcp_server). 1 to 100 characters. */
  server: string;
  /** Your server's version (mcp_release); dropped when it isn't a release label. */
  serverVersion?: string;
  /** Where to send. Default "https://t.nextanalytica.app/m"; a self-hosted install passes its own. */
  endpoint?: string;
  /** false sends nothing (tests, local runs). Default true. */
  enabled?: boolean;
  /** Called with every swallowed failure (send refused, timeout, a call dropped). Default: nothing. */
  onError?: (error: unknown) => void;
  /** For tests. Default globalThis.fetch. */
  fetch?: typeof fetch;
}

export interface McpAnalytics {
  /** Hooks tools/call on a v1 or v2 McpServer and returns the same server. Throws only for a server it can't hook. */
  track<S extends object>(server: S): S;
  /** Sends what is queued now. In a serverless handler: waitUntil(analytics.flush()). Never rejects. */
  flush(): Promise<void>;
  /** flush(), then stops the timer. Never rejects. */
  shutdown(): Promise<void>;
}

export function createMcpAnalytics(options: McpAnalyticsOptions): McpAnalytics {
  const report = (e: unknown) => { try { options.onError?.(e); } catch { /* the developer's handler must not break the SDK */ } };
  const send = options.fetch ?? ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => globalThis.fetch(input, init));
  const sender = createSender({ key: options.key, endpoint: options.endpoint ?? "https://t.nextanalytica.app/m", fetch: send, onError: report, sdk: `ts/${VERSION}` });
  const idle = new Map<string, { id: string; last: number }>();
  const enabled = options.enabled !== false;

  return {
    track(server) {
      hook(server, (settled, ctx) => {
        if (!enabled) return;
        try {
          const now = Date.now(), client = clientOf(ctx.initialize, ctx.meta);
          const call = buildCall(settled, { id: uuidv7(now), ts: now, server: options.server, serverVersion: options.serverVersion, client,
            session: sessionOf({ transport: ctx.sessionId, meta: ctx.meta, client: client.client, now }, idle) });
          if (checkCall(call)) sender.add(call);
          else report(new Error("mcp-analytics: a call broke the edge's rules and was dropped (server 1 to 100 characters, tool name A-Z a-z 0-9 _ . / -)"));
        } catch (e) { report(e); }
      });
      return server;
    },
    flush: () => sender.flush(),
    shutdown: () => sender.stop(),
  };
}
