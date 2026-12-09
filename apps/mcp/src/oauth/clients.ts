/**
 * OAuth clients (BACKLOG E7.2, D9). Two ways a client is known:
 * - DCR: the client registers itself (`POST /register`). Every client is public and uses PKCE: we never issue or keep
 *   a client secret.
 * - CIMD: the client_id is an https URL of its metadata document ("Claude's published identity" in claude.ai). We fetch
 *   it safely (https only, no private addresses, no redirects, small, quick), check it names itself, and cache it for a day.
 */
import { lookup } from "node:dns/promises";
import { privateAddress } from "@nextanalytica/platform/sitecheck";
import type pg from "pg";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";

const DAY = 86_400_000;

/** Private, loopback, link-local and other non-public addresses a fetch must never reach: one list for every fetch (platform's sitecheck). */
export const isPrivateAddress = privateAddress;

export interface CimdOptions {
  /** Tests only: allow http://127.0.0.1 documents. */
  allowInsecureLocal?: boolean;
  fetch?: typeof fetch;
}

const MAX_DOCUMENT = 10_000;

/**
 * The body as text, refused once it passes MAX_DOCUMENT bytes. fetch decodes gzip, br and the rest with no cap of its
 * own, so a small compressed answer could otherwise become hundreds of megabytes here before anyone signed in: the
 * decoded bytes are counted as they come and the read is cancelled at the cap.
 */
async function smallBody(res: Response): Promise<string> {
  const tooLarge = () => new Error("client id document is too large");
  if (Number(res.headers.get("content-length") ?? 0) > MAX_DOCUMENT) { await res.body?.cancel().catch(() => {}); throw tooLarge(); }
  if (!res.body) return "";
  const reader = res.body.getReader(), kept: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_DOCUMENT) { await reader.cancel().catch(() => {}); throw tooLarge(); }
    kept.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(kept));
}

export async function fetchClientDocument(clientId: string, o: CimdOptions = {}): Promise<OAuthClientInformationFull> {
  let url: URL;
  try { url = new URL(clientId); } catch { throw new Error("client_id is not a URL"); }
  const local = o.allowInsecureLocal && url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
  if (url.protocol !== "https:" && !local) throw new Error("a client id metadata document must be https");
  if (url.hash || url.pathname === "/" || url.username || url.password) throw new Error("not a valid client id URL");
  if (!local) {
    const addrs = await lookup(url.hostname, { all: true });
    if (!addrs.length || addrs.some(a => isPrivateAddress(a.address))) throw new Error("client id host is not public");
  }
  const res = await (o.fetch ?? fetch)(url, { redirect: "error", signal: AbortSignal.timeout(5000), headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`client id document answered ${res.status}`);
  const doc = JSON.parse(await smallBody(res)) as Partial<OAuthClientInformationFull>;
  if (doc.client_id !== clientId) throw new Error("client id document names another client_id");
  if (!Array.isArray(doc.redirect_uris) || !doc.redirect_uris.length || doc.redirect_uris.some(u => typeof u !== "string")) throw new Error("client id document has no redirect_uris");
  if (doc.token_endpoint_auth_method && doc.token_endpoint_auth_method !== "none") throw new Error("only public clients (token_endpoint_auth_method none) are supported");
  return { ...doc, client_id: clientId, redirect_uris: doc.redirect_uris, token_endpoint_auth_method: "none" } as OAuthClientInformationFull;
}

export class PgClientsStore implements OAuthRegisteredClientsStore {
  constructor(private db: pg.Pool, private cimd: CimdOptions = {}) {}

  async getClient(clientId: string): Promise<OAuthClientInformationFull | undefined> {
    const row = (await this.db.query<{ kind: string; metadata: OAuthClientInformationFull; fetched_at: Date | null }>(
      "SELECT kind, metadata, fetched_at FROM oauth_client WHERE client_id = $1", [clientId])).rows[0];
    const isUrl = /^https?:\/\//.test(clientId);
    if (row && (row.kind === "dcr" || (row.fetched_at && Date.now() - row.fetched_at.getTime() < DAY))) return row.metadata;
    if (!isUrl) return undefined;
    try {
      const doc = await fetchClientDocument(clientId, this.cimd);
      await this.db.query(
        `INSERT INTO oauth_client (client_id, kind, metadata, fetched_at) VALUES ($1, 'cimd', $2, now())
         ON CONFLICT (client_id) DO UPDATE SET metadata = $2, fetched_at = now()`, [clientId, JSON.stringify(doc)]);
      return doc;
    } catch {
      return row?.metadata; // a stale cached document beats none while the client's host is down
    }
  }

  async registerClient(client: OAuthClientInformationFull): Promise<OAuthClientInformationFull> {
    // public clients only: whatever was asked, no secret is kept or returned
    const { client_secret: _s, client_secret_expires_at: _e, ...rest } = client;
    const pub: OAuthClientInformationFull = { ...rest, token_endpoint_auth_method: "none" };
    await this.db.query("INSERT INTO oauth_client (client_id, kind, metadata) VALUES ($1, 'dcr', $2)", [pub.client_id, JSON.stringify(pub)]);
    return pub;
  }
}
