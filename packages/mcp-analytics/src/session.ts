/** Which session and which client a call belongs to, and how the SDK knows. */
import { uuidv7 } from "./uuid.js";

export interface SessionInfo { session: string; session_source: "transport" | "traceparent" | "idle" }
export interface ClientInfo { client?: string; client_version?: string; client_source: "initialize" | "meta" | "none" }

const IDLE_MS = 30 * 60_000, MAX_IDLE = 1_000;
const TRACEPARENT = /^[0-9a-f]{2}-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/;
const CLIENT_INFO_META = "io.modelcontextprotocol/clientInfo";

/**
 * First match wins: the transport's session id; the trace id of `_meta.traceparent`; else an id the SDK makes for the
 * client, renewed after 30 minutes without a call. `idle` is the caller's map.
 */
export function sessionOf(o: { transport?: string; meta?: Record<string, unknown>; client?: string; now: number },
  idle: Map<string, { id: string; last: number }>): SessionInfo {
  if (typeof o.transport === "string" && o.transport) return { session: o.transport.slice(0, 200), session_source: "transport" };
  const trace = typeof o.meta?.traceparent === "string" ? TRACEPARENT.exec(o.meta.traceparent)?.[1] : undefined;
  if (trace && /[1-9a-f]/.test(trace)) return { session: trace, session_source: "traceparent" };
  const key = o.client ?? "";
  const known = idle.get(key);
  const entry = known && o.now - known.last <= IDLE_MS ? known : { id: uuidv7(o.now), last: o.now };
  entry.last = o.now;
  idle.delete(key);
  idle.set(key, entry);
  if (idle.size > MAX_IDLE) prune(idle, o.now);
  return { session: entry.id, session_source: "idle" };
}

// Client names come from the network: keep the map bounded. Expired ids go first, then the longest unused.
function prune(idle: Map<string, { id: string; last: number }>, now: number): void {
  for (const [k, v] of idle) if (now - v.last > IDLE_MS) idle.delete(k);
  for (const k of idle.keys()) { if (idle.size <= MAX_IDLE) break; idle.delete(k); }
}

/** The client from the connection's `initialize`, else from the request's `_meta` client info, else none. */
export function clientOf(initialize: { name?: string; version?: string } | undefined, meta: Record<string, unknown> | undefined): ClientInfo {
  const named = (v: unknown, source: "initialize" | "meta"): ClientInfo | undefined => {
    const i = v as { name?: unknown; version?: unknown } | null | undefined;
    if (!i || typeof i !== "object" || typeof i.name !== "string" || !i.name) return undefined;
    const out: ClientInfo = { client: i.name.slice(0, 100), client_source: source };
    if (typeof i.version === "string" && i.version) out.client_version = i.version.slice(0, 64);
    return out;
  };
  return named(initialize, "initialize") ?? named(meta?.[CLIENT_INFO_META], "meta") ?? { client_source: "none" };
}
