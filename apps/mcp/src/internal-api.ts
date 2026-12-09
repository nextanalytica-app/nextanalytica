/**
 * The App API's internal routes (`/api/internal/*`), which this server calls to set a project up as the person: the
 * service token says it is us, `X-Member-Id` says for whom. The App API checks the role again and writes the audit row
 * (via 'agent'), so these calls are never audited here too. This server's database role can't write projects.
 */
import { AccessError } from "./store.ts";

/** A project as the dashboard's JSON has it; `token` is its tag key. Only the fields the tools use are named. */
export interface Project { id: string; name: string; domain: string | null; live: boolean; token?: string; apps?: { id: string; platform: "ios" | "android"; appId: string; verifiedAt: string | null }[]; [k: string]: unknown }

export interface InternalApi {
  createProject(memberId: string, body: { name: string; domain?: string; tz?: string }): Promise<Project>;
  addDomain(memberId: string, projectId: string, domain: string): Promise<Project>;
  addApp(memberId: string, projectId: string, platform: "ios" | "android", appId: string): Promise<Project>;
  serverKey(memberId: string, projectId: string, replace: boolean): Promise<{ key: string; project: Project }>;
  goLive(memberId: string, projectId: string): Promise<Project>;
  markRelease(memberId: string, projectId: string, o: { release?: string; at?: string }): Promise<{ id: string; release: string | null; at: string }>;
  /** Writes the project's tag config again (its edge entry), after its conversions changed. */
  syncTag(memberId: string, projectId: string): Promise<Project>;
  /** A project's internal route by its leaf, for a tool of a build's own part. */
  toProject(memberId: string, projectId: string, leaf: string, body: unknown): Promise<Project>;
}

export const BAD_ANSWER = "nextanalytica answered in a way the tool doesn't understand. Try again in a minute.";

/** The App API's answer is a message for the agent, or this server can't reach it. */
export function internalApi(baseUrl: string, token: string, http: typeof fetch = fetch): InternalApi {
  const post = async <T>(memberId: string, path: string, body: unknown): Promise<T> => {
    let r: Response;
    try {
      r = await http(new URL(path, baseUrl), {
        method: "POST", signal: AbortSignal.timeout(15_000),
        headers: { authorization: `Bearer ${token}`, "x-member-id": memberId, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch { throw new AccessError("Setting up projects can't be reached right now. Try again in a minute."); }
    const out = await r.json().catch(() => undefined) as { error?: string; id?: unknown; project?: unknown } | undefined;
    if (!r.ok) throw new AccessError(out?.error ?? "Setting up projects can't be done right now.");
    // every success is a project, a key with its project, or a release marker
    if (!out || typeof out !== "object" || (typeof out.id !== "string" && (typeof out.project !== "object" || !out.project))) throw new AccessError(BAD_ANSWER);
    return out as T;
  };
  const at = (id: string, leaf: string) => `/api/internal/projects/${encodeURIComponent(id)}/${leaf}`;
  return {
    createProject: (m, body) => post(m, "/api/internal/projects", body),
    addDomain: (m, id, domain) => post(m, at(id, "domains"), { domain }),
    addApp: (m, id, platform, appId) => post(m, at(id, "apps"), { platform, app_id: appId }),
    serverKey: async (m, id, replace) => {
      const out = await post<{ key?: unknown; project: Project }>(m, at(id, "server-key"), { replace });
      if (typeof out.key !== "string" || !out.key) throw new AccessError(BAD_ANSWER);
      return { key: out.key, project: out.project };
    },
    goLive: (m, id) => post(m, at(id, "live"), {}),
    markRelease: (m, id, o) => post(m, at(id, "releases"), o),
    syncTag: (m, id) => post(m, at(id, "tag"), {}),
    toProject: (m, id, leaf, body) => post(m, at(id, leaf), body),
  };
}
