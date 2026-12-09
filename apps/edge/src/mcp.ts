/**
 * Tool calls of a customer's MCP server: the server's SDK sends them to `POST /m`, with the project's server key as a
 * bearer (the key list and bearer are those of `/s`). Each call becomes one `mcp_call` row on the `events` topic.
 *
 *   POST https://t.nextanalytica.app/m
 *   Authorization: Bearer nask_…
 *   { "sdk": "ts/0.1.0", "calls": [{ "id": "<uuid>", "ts": 1700000000000, "server": "acme", "tool": "search_orders", "ok": true, … }] }
 *
 * A call's `ts` is kept exactly as sent, or the call is left out when it is more than a day from the edge's clock: the
 * table's key is the project, the local day of `ts` and the call's id, so a resend of one body on either side of local
 * midnight must make the same row. A `user_id` is checked and dropped: the core stores no end-user id.
 */
import { RELEASE_LABEL } from "@nextanalytica/tracker/wire-check";
import { projectRetention, projectTz, type Limit, type ProjectEntry, type Row, type Seen, type Sink } from "./collect";
import { serverDoor } from "./server";

// The field limits live here; the SDK mirrors them and a test proves the two are equal.
export const MCP_MAX_CALLS = 50;
export const MCP_ERROR_KINDS = ["tool_error", "protocol_error", "exception"] as const;
export const MCP_CLIENT_SOURCES = ["initialize", "meta", "none"] as const;
export const MCP_SESSION_SOURCES = ["transport", "traceparent", "idle"] as const;
export const MCP_TOOL = /^[A-Za-z0-9_./-]{1,128}$/, MCP_ARG_KEY = /^[\w.$-]{1,64}$/;
export const MCP_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface McpCall {
  id: string; ts: number; server: string; server_version?: string; tool: string; ok: boolean;
  error_kind?: (typeof MCP_ERROR_KINDS)[number]; duration_ms: number; client?: string; client_version?: string;
  client_source: (typeof MCP_CLIENT_SOURCES)[number]; session?: string; session_source: (typeof MCP_SESSION_SOURCES)[number];
  user_id?: string; args_keys?: string[]; result_size?: number;
}

const DAY = 86_400_000;
const text = (v: unknown, max: number) => typeof v === "string" && v.length >= 1 && v.length <= max;
const whole = (v: unknown, max: number) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max;
const oneOf = (list: readonly string[], v: unknown) => typeof v === "string" && list.includes(v);

/** The body's calls, checked field by field; null when anything is off (the whole batch is refused, nothing half-kept). */
export function checkMcpBatch(body: unknown): { sdk?: string; calls: McpCall[] } | null {
  const b = body as { sdk?: unknown; calls?: unknown } | null;
  if (!b || typeof b !== "object" || (b.sdk !== undefined && !text(b.sdk, 40))) return null;
  if (!Array.isArray(b.calls) || !b.calls.length || b.calls.length > MCP_MAX_CALLS) return null;
  for (const c of b.calls as Record<string, unknown>[]) {
    if (!c || typeof c !== "object" || typeof c.id !== "string" || !MCP_UUID.test(c.id)) return null;
    if (typeof c.ts !== "number" || !Number.isFinite(c.ts) || !text(c.server, 100) || typeof c.tool !== "string" || !MCP_TOOL.test(c.tool) || typeof c.ok !== "boolean") return null;
    if (c.ok ? c.error_kind !== undefined : !oneOf(MCP_ERROR_KINDS, c.error_kind)) return null;
    if (!whole(c.duration_ms, 3_600_000) || !oneOf(MCP_CLIENT_SOURCES, c.client_source) || !oneOf(MCP_SESSION_SOURCES, c.session_source)) return null;
    if ((c.server_version !== undefined && typeof c.server_version !== "string") || (c.client !== undefined && !text(c.client, 100)) || (c.client_version !== undefined && !text(c.client_version, 64))) return null;
    if ((c.session !== undefined && !text(c.session, 200)) || (c.user_id !== undefined && !text(c.user_id, 200))) return null;
    if (c.result_size !== undefined && !whole(c.result_size, 4_294_967_295)) return null;
    if (c.args_keys !== undefined && (!Array.isArray(c.args_keys) || c.args_keys.length > 20 || c.args_keys.some(k => typeof k !== "string" || !MCP_ARG_KEY.test(k)))) return null;
  }
  return { sdk: b.sdk as string | undefined, calls: b.calls as McpCall[] };
}

export async function mcpCalls(req: Request, d: {
  /** The project's key for a server key's hash (`srv:<hash>`), then the project's entry. */
  keyFor: (hash: string) => Promise<string | null>; lookup: (key: string) => Promise<ProjectEntry | null>;
  sink: Sink; limit?: Limit; now?: number; seen?: Seen;
  /** The operator's block list, by the project's key. */
  blocked?: (projectKey: string) => boolean;
}): Promise<{ status: number; accepted: number }> {
  const door = await serverDoor(req, d, "mcp");
  if ("status" in door) return { status: door.status, accepted: 0 };
  const { key, project } = door;
  const batch = checkMcpBatch(door.body);
  if (!batch) return { status: 400, accepted: 0 };
  // A project that isn't live yet is noted, never stored: 202, nothing kept.
  if (project.live === false) { d.seen?.(key, "server", "server", ["mcp_call"]); return { status: 202, accepted: 0 }; }
  const now = d.now ?? Date.now(), at = new Date(now).toISOString();
  const rows: Row[] = batch.calls.filter(c => Math.abs(c.ts - now) <= DAY).map(c => ({
    project_id: project.projectId, type: "mcp_call", ts: new Date(c.ts).toISOString(), received_at: at,
    tz: projectTz(project), retention_days: projectRetention(project), event_id: c.id.toLowerCase(),
    server: c.server, server_version: c.server_version !== undefined && RELEASE_LABEL.test(c.server_version) ? c.server_version : "", tool: c.tool,
    ok: c.ok ? 1 : 0, error_kind: c.error_kind ?? "", duration_ms: c.duration_ms, client: c.client ?? "", client_version: c.client_version ?? "",
    client_source: c.client_source, session_id: c.session ?? "", session_source: c.session_source,
    args_keys: (c.args_keys ?? []).join(","), result_size: c.result_size ?? 0, sdk: batch.sdk ?? "",
  }));
  if (rows.length) await d.sink(rows, project.region === "us" ? "us" : "eu");
  return { status: 202, accepted: rows.length };
}
