/**
 * Connectors in the App API (BACKLOG E11.1, E11.2, E11.4; A34; prototype `mcpList`, `addMcp`): an owner or admin
 * connects a tool's MCP server once for the project, from our catalogue or by its address; everyone on the project
 * then acts through it with their own agent (`call_connector` in the MCP server). The sign-in is sealed in the
 * secrets store at once and only the MCP server opens it, for one call at a time. Any connector can be blocked, or
 * all of them by default.
 */
import { randomBytes } from "node:crypto";
import { sha256 } from "@nextanalytica/auth";
import { can } from "@nextanalytica/core/policy";
import { CLOUD_CONNECTOR_ROWS, IN_CLOUD_HOW } from "@nextanalytica/core/cloud";
import { catalogueWith, connectorById, keptTools, NO_CONNECTOR_EXTRAS, type CatalogConnector, type ConnectorExtras } from "@nextanalytica/core/connectors";
import { uuidv7 } from "@nextanalytica/db/ids";
import { asMember, type Db } from "@nextanalytica/db/scope";
import { deleteSecret, putSecret } from "@nextanalytica/db/secrets";
import { ConnectorError, finishSignIn, listTools, publicFetch, serverUrl, startSignIn, type Clients, type Kept } from "@nextanalytica/platform/mcpclient";
import { no, type Projects } from "./projects.ts";
import { scrubText } from "@nextanalytica/platform/logger";

export interface ConnectorOptions {
  master: Buffer;
  /** Tests connect to a server on loopback over http. */
  loopback?: boolean;
  /** The build's own connector rows and the money feature a connector needs (ee/'s); none by default. */
  extras?: ConnectorExtras;
}

const SIGNIN_TTL_MS = 10 * 60_000;
type Row = { id: string; kind: string; name: string | null; url: string | null; auth: string | null; status: string; blocked: boolean; connected_by: string; connected_at: Date; tools: { name: string; description: string; annotations?: Record<string, unknown> }[] | null; error: string | null };

export class Connectors {
  readonly http: typeof fetch;
  /** The open catalogue with the build's rows. */
  private readonly catalogue: CatalogConnector[];
  /** The cloud's connectors this build has no row for, by name and description: listed as the cloud's, never connected. */
  private readonly cloud: Pick<CatalogConnector, "id" | "name" | "site" | "category" | "description">[];
  constructor(readonly projects: Projects, readonly o: ConnectorOptions) {
    this.http = publicFetch({ loopback: o.loopback });
    this.catalogue = catalogueWith((o.extras ?? NO_CONNECTOR_EXTRAS).rows);
    this.cloud = CLOUD_CONNECTOR_ROWS.filter(p => !connectorById(p.row.id, this.catalogue)).map(({ row: { id, name, site, category, description } }) => ({ id, name, site, category, description }));
  }

  private get redirectUri() { return new URL("/api/connectors/callback", this.projects.o.publicUrl).href; }
  /** Every region host's callback, so one registration at a tool's sign-in server serves them all. */
  private get redirectUris() { return Object.values({ ...this.projects.o.hosts, app: undefined }).filter((h): h is string => !!h).map(h => new URL("/api/connectors/callback", h).href); }
  private clients(): Clients {
    const g = this.projects.o.global;
    return {
      get: async as => (await g.query<{ client: never }>("SELECT client FROM mcp_client WHERE auth_server = $1", [as])).rows[0]?.client ?? null,
      set: async (as, c) => { await g.query("INSERT INTO mcp_client (auth_server, client) VALUES ($1, $2) ON CONFLICT (auth_server) DO UPDATE SET client = EXCLUDED.client", [as, JSON.stringify(c)]); },
    };
  }

  private async at(memberId: string, projectId: string, manage = false) {
    const a = await this.projects.access(memberId, projectId);
    if (manage && !can(a.role, "manage_connectors")) no(403, "Only the project's owners and admins can connect, block or disconnect tools.");
    return { a, db: this.projects.db(a.region, projectId) };
  }
  private names = async (ids: string[]) => new Map((await this.projects.o.global.query<{ id: string; name: string }>("SELECT id, coalesce(nullif(name, ''), email) AS name FROM member WHERE id = ANY($1)", [ids])).rows.map(r => [r.id, r.name]));

  /** The Connectors window: the catalogue, what's connected here, the team rule, the latest activity. */
  async list(memberId: string, projectId: string) {
    const { a, db } = await this.at(memberId, projectId);
    const rows = (await db.query<Row>("SELECT id, kind, name, url, auth, status, blocked, connected_by, connected_at, tools, error FROM connector WHERE project_id = $1 ORDER BY connected_at", [projectId])).rows;
    const policy = (await db.query<{ default_policy: string }>("SELECT default_policy FROM connector_rules WHERE project_id = $1", [projectId])).rows[0]?.default_policy ?? "allow_all";
    const activity = (await db.query<{ connector_id: string; member_id: string; action: string; target: string | null; result: string; at: Date }>(
      "SELECT connector_id, member_id, action, target, result, at FROM connector_activity WHERE project_id = $1 ORDER BY at DESC LIMIT 50", [projectId])).rows;
    const who = await this.names([...new Set([...rows.map(r => r.connected_by), ...activity.map(x => x.member_id)])]);
    return {
      catalogue: this.catalogue.map(c => ({ ...c, connected: rows.some(r => r.kind === c.id && r.status !== "disconnected") })),
      ...(this.cloud.length ? { cloud: this.cloud } : {}),
      connected: rows.map(r => ({
        id: r.id, kind: r.kind, name: r.name ?? connectorById(r.kind, this.catalogue)?.name ?? r.kind, url: r.url, auth: r.auth, status: r.status, blocked: r.blocked, error: r.error,
        connectedBy: who.get(r.connected_by) ?? "a former member", connectedAt: r.connected_at.toISOString(), tools: (r.tools ?? []).map(t => ({ name: t.name, description: t.description })),
      })),
      policy, canManage: can(a.role, "manage_connectors"),
      activity: activity.map(x => ({ connector: rows.find(r => r.id === x.connector_id)?.name ?? connectorById(rows.find(r => r.id === x.connector_id)?.kind ?? "", this.catalogue)?.name ?? "A connector", who: who.get(x.member_id) ?? "a former member", action: x.action, target: x.target, result: x.result, at: x.at.toISOString() })),
    };
  }

  /**
   * Connect a tool: from the catalogue (`catalogId`) or by address (`name`, `url`, `auth`, `apiKey`). OAuth answers with
   * the address to send the person to; an API key or no sign-in is checked by listing the server's tools at once.
   */
  async add(memberId: string, projectId: string, input: { catalogId?: unknown; name?: unknown; url?: unknown; auth?: unknown; apiKey?: unknown }) {
    const { db } = await this.at(memberId, projectId, true);
    const cat = typeof input.catalogId === "string" ? connectorById(input.catalogId, this.catalogue) ?? (this.cloud.some(c => c.id === input.catalogId) ? no(409, IN_CLOUD_HOW) : no(400, "No such connector in the catalogue.")) : null;
    const name = cat?.name ?? String(input.name ?? "").trim().slice(0, 60);
    if (!name) no(400, "Give the connector a name.");
    const url = serverUrl(cat?.url ?? input.url, { loopback: this.o.loopback }) ?? no(400, cat ? `${name} has no server address yet. Add it by its address.` : "Paste the server's address. It starts with https://");
    const auth = (cat?.auth ?? input.auth) as string;
    if (!["oauth", "api_key", "none"].includes(auth)) no(400, "Say how it signs in: oauth, api_key or none.");
    const money = (this.o.extras ?? NO_CONNECTOR_EXTRAS).feature(cat?.id ?? "", url.hostname); // a connector the build marks as a money feature (the rule is in ee/)
    if (money) await this.projects.entitle(projectId, money);
    const kind = cat?.id ?? `own-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "server"}`;
    // another address or another way of signing in is another server: the sign-in someone gave the old one is taken
    // back as Disconnect does, so it never goes to the new one (security audit 2026-11-18). Unlinked before the new
    // address is written, in the same transaction, so no call ever reads the new address with the old sign-in.
    const id = await db.tx(async t => {
      const before = (await t.query<{ id: string; url: string | null; auth: string | null }>("SELECT id, url, auth FROM connector WHERE project_id = $1 AND kind = $2 FOR UPDATE", [projectId, kind])).rows[0];
      if (before && (before.url !== url.href || before.auth !== auth)) await this.unlink(t, projectId, before.id, before.auth);
      return (await t.query<{ id: string }>(
        `INSERT INTO connector (id, project_id, kind, name, url, auth, status, connected_by) VALUES ($1, $2, $3, $4, $5, $6, 'disconnected', $7)
         ON CONFLICT (project_id, kind) DO UPDATE SET name = EXCLUDED.name, url = EXCLUDED.url, auth = EXCLUDED.auth, connected_by = EXCLUDED.connected_by, connected_at = now()
         RETURNING id`, [uuidv7(), projectId, kind, name, url.href, auth, memberId])).rows[0]!.id;
    });
    // under Block all, a new connector starts blocked
    await db.query("UPDATE connector SET blocked = true WHERE id = $1 AND EXISTS (SELECT 1 FROM connector_rules r WHERE r.project_id = $2 AND r.default_policy = 'block_all')", [id, projectId]);
    if (auth === "oauth") return { id, redirect: await this.begin(db, memberId, projectId, id, url.href) };
    const key = auth === "api_key" ? String(input.apiKey ?? "").trim() : "";
    if (auth === "api_key" && (key.length < 4 || key.length > 4000)) no(400, "Paste the API key.");
    await this.finish(db, projectId, id, kind, url.href, auth === "api_key" ? { apiKey: key } : {});
    return { id, ...(await this.list(memberId, projectId)) };
  }

  /** Reconnect: sign in again (OAuth), or check the server again. */
  async reconnect(memberId: string, projectId: string, connectorId: string) {
    const { db } = await this.at(memberId, projectId, true);
    const c = await this.row(db, projectId, connectorId);
    if (c.auth === "oauth") return { id: c.id, redirect: await this.begin(db, memberId, projectId, c.id, c.url!) };
    // an API key is sealed and only the MCP server opens it: a new key means connecting again with it
    if (c.auth === "api_key") no(409, "Disconnect it, then connect again with the API key.");
    await this.finish(db, projectId, c.id, c.kind, c.url!, {});
    return { id: c.id, ...(await this.list(memberId, projectId)) };
  }

  private async row(db: Db, projectId: string, connectorId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(connectorId)) no(404, "No such connector.");
    return (await db.query<Row>("SELECT id, kind, name, url, auth, status, blocked, connected_by, connected_at, tools, error FROM connector WHERE project_id = $1 AND id = $2", [projectId, connectorId])).rows[0] ?? no(404, "No such connector.");
  }

  private async begin(_db: Db, memberId: string, projectId: string, connectorId: string, server: string) {
    const state = randomBytes(24).toString("base64url");
    let s;
    try { s = await startSignIn({ server, redirectUri: this.redirectUri, redirectUris: this.redirectUris, state, clients: this.clients(), http: this.http }); }
    catch (e) { no(502, e instanceof ConnectorError ? `${e.message}.` : "Its sign-in isn't available."); }
    const g = asMember(this.projects.o.global, memberId); // the member's own sign-in (global 0027)
    await g.query("DELETE FROM connector_signin WHERE created_at < now() - interval '10 minutes'");
    await g.query(
      "INSERT INTO connector_signin (state_hash, project_id, connector_id, member_id, server, auth_server, client_id, verifier) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
      [sha256(state), projectId, connectorId, memberId, server, s!.as, s!.clientId, s!.verifier]);
    return s!.url;
  }

  /** Seal the sign-in, list the tools (a read-only connector's read ones only), mark it connected; a server that refuses marks it `error` with why. */
  private async finish(db: Db, projectId: string, connectorId: string, kind: string, server: string, kept: Partial<Kept> & { apiKey?: string }) {
    try {
      const tools = keptTools(kind, await listTools(server, { bearer: kept.apiKey ?? kept.access }, this.http), this.catalogue);
      const old = (await db.query<{ secret_ref: string }>("SELECT secret_ref FROM connector_credential WHERE connector_id = $1", [connectorId])).rows[0]?.secret_ref;
      if (kept.apiKey || kept.access) {
        const ref = await putSecret(db, projectId, "connector_token", JSON.stringify(kept), this.o.master);
        await db.query(`INSERT INTO connector_credential (connector_id, project_id, secret_ref, rotated_at) VALUES ($1, $2, $3, now())
          ON CONFLICT (connector_id) DO UPDATE SET secret_ref = EXCLUDED.secret_ref, rotated_at = now()`, [connectorId, projectId, ref]);
        if (old && old !== ref) await deleteSecret(db, projectId, old);
      }
      await db.query("UPDATE connector SET status = 'connected', error = NULL, tools = $3, tools_at = now() WHERE project_id = $1 AND id = $2", [projectId, connectorId, JSON.stringify(tools)]);
    } catch (e) {
      const why = e instanceof ConnectorError ? e.message : "It couldn't be reached";
      await db.query("UPDATE connector SET status = 'error', error = $3 WHERE project_id = $1 AND id = $2", [projectId, connectorId, why]);
      no(502, `${why}.`);
    }
  }

  /** The tool sent the person back: the state is ours, unused, recent, and this is the person who started. */
  async callback(memberId: string | null, code: unknown, state: unknown): Promise<{ projectId: string; connectorId: string; error?: string }> {
    // only the member who started it finds it (global 0027): another browser can't finish it, or spend it
    const s = memberId ? (await asMember(this.projects.o.global, memberId).query<{ project_id: string; connector_id: string; member_id: string; server: string; auth_server: string; client_id: string; verifier: string; created_at: Date }>(
      "DELETE FROM connector_signin WHERE state_hash = $1 RETURNING project_id, connector_id, member_id, server, auth_server, client_id, verifier, created_at", [sha256(String(state ?? ""))])).rows[0] : undefined;
    if (!s || Date.now() - s.created_at.getTime() > SIGNIN_TTL_MS) no(400, "This sign-in expired, or someone else started it. Connect again from the project, signed in as yourself.");
    if (s!.member_id !== memberId) no(403, "Finish connecting in the browser where you started, signed in as yourself.");
    const { db } = await this.at(memberId!, s!.project_id, true);
    // a sign-in is for the server it started with: one re-added at another address since gets none of it
    const now = (await db.query<{ url: string | null; kind: string }>("SELECT url, kind FROM connector WHERE project_id = $1 AND id = $2", [s!.project_id, s!.connector_id])).rows[0];
    if (now?.url !== s!.server) return { projectId: s!.project_id, connectorId: s!.connector_id, error: "The connector's address changed since this sign-in started. Connect it again." };
    try {
      const kept = await finishSignIn({ server: s!.server, as: s!.auth_server, clientId: s!.client_id, code: String(code ?? ""), verifier: s!.verifier, redirectUri: this.redirectUri, clients: this.clients(), http: this.http });
      await this.finish(db, s!.project_id, s!.connector_id, now!.kind, s!.server, kept);
      return { projectId: s!.project_id, connectorId: s!.connector_id };
    } catch (e) {
      return { projectId: s!.project_id, connectorId: s!.connector_id, error: scrubText((e as Error).message) };
    }
  }

  /**
   * Disconnect: the sealed sign-in is unlinked at once; the worker takes the tokens back at the tool and deletes the
   * sealed value (`connector_revoke`), since the App API never opens one (§12). Its activity stays.
   */
  async disconnect(memberId: string, projectId: string, connectorId: string) {
    const { db } = await this.at(memberId, projectId, true);
    const c = await this.row(db, projectId, connectorId);
    await this.unlink(db, projectId, c.id, c.auth);
    return this.list(memberId, projectId);
  }

  /** The sealed sign-in unlinked and queued to be taken back at the tool; the connector disconnected, its tools gone. */
  private async unlink(db: Db, projectId: string, connectorId: string, auth: string | null) {
    const ref = (await db.query<{ secret_ref: string }>("DELETE FROM connector_credential WHERE connector_id = $1 RETURNING secret_ref", [connectorId])).rows[0]?.secret_ref;
    if (ref) await db.query("INSERT INTO job (id, kind, payload) VALUES ($1, 'connector_revoke', $2)", [uuidv7(), JSON.stringify({ projectId, secretRef: ref, oauth: auth === "oauth" })]);
    await db.query("UPDATE connector SET status = 'disconnected', tools = NULL, error = NULL WHERE project_id = $1 AND id = $2", [projectId, connectorId]);
  }

  /** Block one connector for everyone, or let it be used again. */
  async block(memberId: string, projectId: string, connectorId: string, blocked: unknown) {
    if (typeof blocked !== "boolean") no(400, "Say blocked: true or false.");
    const { db } = await this.at(memberId, projectId, true);
    await this.row(db, projectId, connectorId);
    await db.query("UPDATE connector SET blocked = $3, blocked_by = CASE WHEN $3 THEN $4::uuid END WHERE project_id = $1 AND id = $2", [projectId, connectorId, blocked, memberId]);
    return this.list(memberId, projectId);
  }

  /** The team rule (prototype "Connectors the team may use"): Allow all, or Block all; one can then be allowed or blocked on its page. */
  async rules(memberId: string, projectId: string, policy: unknown) {
    if (policy !== "allow_all" && policy !== "block_all") no(400, "Say allow_all or block_all.");
    const { db } = await this.at(memberId, projectId, true);
    // Allow all and Block all set every connector at once; a connector connected later starts the same way
    await db.query("INSERT INTO connector_rules (project_id, default_policy) VALUES ($1, $2) ON CONFLICT (project_id) DO UPDATE SET default_policy = EXCLUDED.default_policy", [projectId, policy]);
    await db.query("UPDATE connector SET blocked = $2, blocked_by = CASE WHEN $2 THEN $3::uuid END WHERE project_id = $1", [projectId, policy === "block_all", memberId]);
    return this.list(memberId, projectId);
  }
}
