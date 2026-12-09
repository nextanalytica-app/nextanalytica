/** The wizard's sign-in: a fake authorization server (fetch) and a fake browser that comes back to the loopback port. */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { callTool, codeFrom, pkce, signIn, tagKey, WIZARD_CLIENT, type Session } from "../src/signin.ts";

const MCP = "https://mcp.example.test/mcp";
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

/** The server's side: registers the client, and gives a token for the right code and verifier. */
function server() {
  const seen: { url: string; body: string }[] = [];
  let challenge = "";
  const fetch = (async (url: string, init?: RequestInit) => {
    const body = String(init?.body ?? "");
    seen.push({ url, body });
    if (url.endsWith("/register")) return json({ client_id: "c1" }, 201);
    if (url.endsWith("/token")) {
      const p = new URLSearchParams(body);
      const ok = p.get("code") === "nac_1" && createHash("sha256").update(p.get("code_verifier") ?? "").digest("base64url") === challenge;
      return ok ? json({ access_token: "naa_secret", refresh_token: "nar_secret" }) : json({ error: "invalid_grant" }, 400);
    }
    return json({});
  }) as unknown as typeof globalThis.fetch;
  /** The browser: reads the authorize address, then lands on the redirect as the sign-in page would send it. */
  const browser = (answer: (redirect: URL, state: string) => void) => (url: string) => {
    const u = new URL(url);
    challenge = u.searchParams.get("code_challenge")!;
    answer(new URL(u.searchParams.get("redirect_uri")!), u.searchParams.get("state")!);
  };
  return { seen, fetch, browser };
}

describe("signing in from the terminal", () => {
  it("registers a public client on a loopback address, opens the sign-in page and trades the code for a token (PKCE)", async () => {
    const s = server(), said: string[] = [];
    let opened = "";
    const session = await signIn({ mcpUrl: MCP, fetch: s.fetch, say: t => said.push(t), open: s.browser((to, state) => {
      opened = to.href;
      to.searchParams.set("code", "nac_1"); to.searchParams.set("state", state);
      void fetch(to);
    }) });
    expect(session.token).toBe("naa_secret");
    expect(opened).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    const reg = JSON.parse(s.seen[0]!.body);
    expect(s.seen[0]!.url).toBe("https://mcp.example.test/register");
    expect(reg).toMatchObject({ redirect_uris: [opened], token_endpoint_auth_method: "none" });
    expect(new URLSearchParams(s.seen[1]!.body).get("resource")).toBe(MCP);
    // the address is printed for a person whose browser didn't open; the token never is
    expect(said.join("\n")).toContain("https://mcp.example.test/authorize?");
    expect(said.join("\n")).not.toContain("naa_secret");
    await session.revoke();
    expect(s.seen.at(-1)).toMatchObject({ url: "https://mcp.example.test/revoke", body: "token=naa_secret&client_id=c1" });
  });

  it("on the cloud, names itself by its client document and registers nothing; without the document, registers", async () => {
    const run = async (document: boolean) => {
      const s = server(), urls: string[] = [];
      let client = "";
      const f = (async (url: string, init?: RequestInit) => { urls.push(url); return url === WIZARD_CLIENT ? new Response("{}", { status: document ? 200 : 404 }) : s.fetch(url, init); }) as unknown as typeof fetch;
      await signIn({ fetch: f, say: () => {}, open: url => {
        client = new URL(url).searchParams.get("client_id")!;
        s.browser((to, state) => { to.searchParams.set("code", "nac_1"); to.searchParams.set("state", state); void fetch(to); })(url);
      } });
      return { client, registered: urls.includes("https://mcp.nextanalytica.app/register") };
    };
    expect(await run(true)).toEqual({ client: WIZARD_CLIENT, registered: false });
    expect(await run(false)).toEqual({ client: "c1", registered: true });
  });

  it("with the browser on another computer, takes the pasted address instead", async () => {
    const s = server();
    let paste!: (address: string) => void;
    const session = await signIn({ mcpUrl: MCP, fetch: s.fetch, say: () => {}, paste: () => new Promise(r => { paste = r; }), open: s.browser((to, state) => {
      to.searchParams.set("code", "nac_1"); to.searchParams.set("state", state);
      setTimeout(() => paste(` ${to.href}\n`), 5);
    }) });
    expect(session.token).toBe("naa_secret");
  });

  it("stops on Cancel, on another sign-in's code, and when nobody comes back", async () => {
    const s = server();
    // the browser comes back at once, so a long wait costs nothing; a short one raced a slow runner's loopback. The page's
    // own request may be cut when the wizard stops listening: that's not what these cases test
    const back = (set: (to: URL, state: string) => void) => signIn({ mcpUrl: MCP, fetch: s.fetch, say: () => {}, waitMs: 10_000, open: s.browser((to, state) => { set(to, state); fetch(to).catch(() => {}); }) });
    await expect(back(to => to.searchParams.set("error", "access_denied"))).rejects.toThrow("You pressed Cancel");
    await expect(back(to => { to.searchParams.set("code", "nac_1"); to.searchParams.set("state", "someone-elses"); })).rejects.toThrow("isn't the one this wizard started");
    await expect(signIn({ mcpUrl: MCP, fetch: s.fetch, say: () => {}, waitMs: 20, open: () => {} })).rejects.toThrow("Nobody signed in");
  });

  it("says so when nextanalytica can't register it", async () => {
    await expect(signIn({ mcpUrl: MCP, fetch: (async () => json({}, 429)) as unknown as typeof fetch, say: () => {}, open: () => {} })).rejects.toThrow("Too many sign-ins");
  });

  it("pkce: the challenge is the verifier's SHA-256 (RFC 7636's example)", () => {
    expect(pkce("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk").challenge).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    expect(() => codeFrom("not an address", "s")).toThrow("http://127.0.0.1");
  });
});

describe("calling the MCP server's tools", () => {
  const s: Session = { token: "naa_secret", mcpUrl: MCP, revoke: async () => {} };
  const answer = (o: unknown, isError = false) => JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: typeof o === "string" ? o : JSON.stringify(o) }], isError } });

  it("sends the token as a bearer and reads a JSON answer or a server-sent event", async () => {
    let init: RequestInit | undefined;
    const f = (async (_u: string, i?: RequestInit) => { init = i; return new Response(answer({ tag_key: "na_abc123XYZ789" }), { headers: { "content-type": "application/json" } }); }) as unknown as typeof fetch;
    expect(await tagKey(s, { name: "shop" }, f)).toBe("na_abc123XYZ789");
    expect((init!.headers as Record<string, string>).authorization).toBe("Bearer naa_secret");
    expect(JSON.parse(String(init!.body))).toMatchObject({ method: "tools/call", params: { name: "create_project", arguments: { name: "shop" } } });

    const sse = (async () => new Response(`event: message\ndata: ${answer({ script: '<script async src="https://t.nextanalytica.app/t.js" data-project="na_abc123XYZ789"></script>' })}\n\n`, { headers: { "content-type": "text/event-stream" } })) as unknown as typeof fetch;
    expect(await tagKey(s, { id: "p1" }, sse)).toBe("na_abc123XYZ789");
  });

  it("gives the server's own words when a tool refuses (a read-only sign-in), and a plain line when it can't be reached", async () => {
    const refused = (async () => new Response(answer("This connection is read only.", true), { headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    await expect(callTool(s, "create_project", { name: "shop" }, refused)).rejects.toThrow("This connection is read only.");
    await expect(callTool(s, "list_projects", {}, (async () => new Response("", { status: 401 })) as unknown as typeof fetch)).rejects.toThrow("The sign-in ended");
    await expect(callTool(s, "list_projects", {}, (async () => new Response("", { status: 502 })) as unknown as typeof fetch)).rejects.toThrow("Couldn't reach nextanalytica.");
  });
});
