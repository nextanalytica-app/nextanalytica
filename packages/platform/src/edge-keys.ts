/**
 * The edge's list of project keys: when a project is connected, its public tracker key is written where the Cloudflare
 * Worker looks it up (a KV namespace: key → { projectId, domain }). The Worker's own admin door live (no Cloudflare
 * token), or Cloudflare's KV REST API; a map in memory locally.
 */
/** `salt`: the project's own, for hashing a signed-in person's id at the edge; without it no person is kept. */
/** `keepIp`, `dnt`, `hosts`: the project's privacy settings, which the edge enforces on every batch. */
/**
 * `sample`: the project's organisation is over its plan's events this month: the edge keeps 1 visitor in
 * `rate` for that month (`YYYY-MM`, UTC). Set and cleared by the API's hourly sweep; absent, every event is kept.
 */
/**
 * `config`: the tracker's remote config, what the owner switched on in Settings; served to browsers by `GET /c`.
 * `nullOrigin`: whether the project counts batches sent with `Origin: null` (absent: dropped).
 */
/** `tz`, `retention_days`: the project's time zone and how long its rows are kept (the edge's `ProjectEntry` reads both). */
/** `region`: where the project's data lives; the edge sends its batches to that region's ingest (A35). */
/**
 * `domain`: absent while the project has none yet (it was made by name). `live`: the project is in real use (`live_at`).
 * `pending`: the hosts whose tag isn't verified yet (§7.16 step 3). A batch from one of them is a check only: the edge
 * tells the API the tag was found and stores nothing. Absent or empty, every host is verified.
 */
export type EdgeEntry = { projectId: string; domain?: string; live?: boolean; salt?: string; keepIp?: boolean; dnt?: boolean; hosts?: string[]; sample?: { month: string; rate: number };
  config?: Record<string, unknown>; nullOrigin?: boolean; tz?: string; retention_days?: number; region?: "eu" | "us"; pending?: string[];
  /** The project's mobile apps, by platform and app id; `verified`: its first release batch has been seen. */
  apps?: { pl: "ios" | "android"; id: string; verified: boolean }[] };
/** A project's preview host's allow-list, `pv:<host key>` in the same namespace, read by the preview proxy. */
export type PreviewEntry = { projectId: string; domains: string[] };
export interface EdgeKeys {
  put(key: string, e: EdgeEntry): Promise<void>; remove(key: string): Promise<void>;
  putPreview(hostKey: string, e: PreviewEntry): Promise<void>; removePreview(hostKey: string): Promise<void>;
  /** A server key's SHA-256 to its project's key (`srv:<hash>`), for server events at `POST /s` (E4.1). */
  putServerKey(hash: string, projectKey: string): Promise<void>; removeServerKey(hash: string): Promise<void>;
}

export class MemoryEdgeKeys implements EdgeKeys {
  readonly entries = new Map<string, EdgeEntry>();
  readonly previews = new Map<string, PreviewEntry>();
  async put(key: string, e: EdgeEntry) { this.entries.set(key, { ...e }); }
  async remove(key: string) { this.entries.delete(key); }
  async putPreview(hostKey: string, e: PreviewEntry) { this.previews.set(hostKey, { ...e, domains: [...e.domains] }); }
  async removePreview(hostKey: string) { this.previews.delete(hostKey); }
  readonly serverKeys = new Map<string, string>();
  async putServerKey(hash: string, projectKey: string) { this.serverKeys.set(hash, projectKey); }
  async removeServerKey(hash: string) { this.serverKeys.delete(hash); }
}

/** Cloudflare's KV REST API, with a token scoped to this one namespace. */
export function cloudflareEdgeKeys(o: { accountId: string; namespaceId: string; token: string }, f: typeof fetch = fetch): EdgeKeys {
  const url = (k: string) => `https://api.cloudflare.com/client/v4/accounts/${o.accountId}/storage/kv/namespaces/${o.namespaceId}/values/${encodeURIComponent(k)}`;
  const send = async (k: string, init: RequestInit) => {
    const r = await f(url(k), { ...init, headers: { authorization: `Bearer ${o.token}`, ...(init.headers ?? {}) } });
    if (!r.ok) throw new Error(`Cloudflare KV answered ${r.status}`);
  };
  return {
    put: (k, e) => send(k, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(e) }),
    remove: (k) => send(k, { method: "DELETE" }),
    putPreview: (k, e) => send(`pv:${k}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(e) }),
    removePreview: (k) => send(`pv:${k}`, { method: "DELETE" }),
    putServerKey: (h, key) => send(`srv:${h}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ key }) }),
    removeServerKey: (h) => send(`srv:${h}`, { method: "DELETE" }),
  };
}

/**
 * The edge Worker's `POST /_admin/keys` (apps/edge/src/admin.ts), with its admin token: the same KV layout, written by
 * the Worker itself, so no Cloudflare API token is needed here. A refusal throws with the status only.
 */
export function workerEdgeKeys(o: { url: string; token: string }, f: typeof fetch = fetch): EdgeKeys {
  const endpoint = `${o.url.replace(/\/+$/, "")}/_admin/keys`;
  const send = async (op: string, key: string, value?: unknown) => {
    const r = await f(endpoint, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${o.token}` },
      body: JSON.stringify({ op, key, value }), signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`edge admin answered ${r.status}`);
  };
  return {
    put: (k, e) => send("put", k, e),
    remove: (k) => send("remove", k),
    putPreview: (k, e) => send("putPreview", k, e),
    removePreview: (k) => send("removePreview", k),
    putServerKey: (h, key) => send("putServerKey", h, { key }),
    removeServerKey: (h) => send("removeServerKey", h),
  };
}
