import { describe, expect, it } from "vitest";
import { finishSignIn, freshToken, startSignIn } from "../src/mcpclient.ts";

/**
 * A server address with a query (Klaviyo's `?read-only=true`, LaunchDarkly's `?toolsets=`) is still one resource: the
 * sign-in names it without the query, as the server's own metadata does (RFC 8707: a resource should carry no query).
 */
const server = "https://mcp.example.com/mcp?read-only=true", as = "https://mcp.example.com";
const meta = { issuer: as, authorization_endpoint: `${as}/authorize`, token_endpoint: `${as}/token`, registration_endpoint: `${as}/register`,
  response_types_supported: ["code"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"] };
const client = { client_id: "c1", redirect_uris: ["https://app.example/api/connectors/callback"], token_endpoint_auth_method: "none" };
const clients = { get: async () => client as never, set: async () => {} };

/** The vendor over fetch: its metadata, and its token endpoint, which records each form it was sent. */
function vendor(forms: URLSearchParams[]): typeof fetch {
  return (async (u: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof u === "string" || u instanceof URL ? u : u.url);
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return Response.json({ resource: "https://mcp.example.com/mcp", authorization_servers: [as] });
    if (url.pathname.startsWith("/.well-known/")) return Response.json(meta);
    if (url.pathname === "/token") { forms.push(new URLSearchParams(String(init?.body))); return Response.json({ access_token: "at", refresh_token: "rt", expires_in: 3600, token_type: "Bearer" }); }
    return new Response(null, { status: 404 });
  }) as typeof fetch;
}

describe("a connector's address with a query", () => {
  it("signs in for the server without its query, and keeps which resource it was", async () => {
    const forms: URLSearchParams[] = [], http = vendor(forms);
    const s = await startSignIn({ server, redirectUri: client.redirect_uris[0]!, state: "s", clients, http });
    expect(new URL(s.url).searchParams.get("resource")).toBe("https://mcp.example.com/mcp");
    const kept = await finishSignIn({ server, as, clientId: "c1", code: "code", verifier: s.verifier, redirectUri: client.redirect_uris[0]!, clients, http });
    expect(forms[0]!.get("resource")).toBe("https://mcp.example.com/mcp");
    expect(kept.resource).toBe("https://mcp.example.com/mcp");
  });

  it("refreshes for the resource the token was given for", async () => {
    const forms: URLSearchParams[] = [], http = vendor(forms);
    const late = { access: "old", refresh: "rt", expiresAt: Date.now(), as, clientId: "c1" };
    await freshToken({ server, kept: { ...late, resource: "https://mcp.example.com/mcp" }, clients, http });
    expect(forms[0]!.get("resource")).toBe("https://mcp.example.com/mcp");
    // a token kept before resources were kept was given for the whole address, and refreshes for it
    await freshToken({ server, kept: late, clients, http });
    expect(forms[1]!.get("resource")).toBe(server);
  });
});
