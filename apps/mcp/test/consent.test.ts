/** The consent page's choice before the person picks (security review 2026-11-29): write only where the access goes somewhere we know. */
import { describe, expect, it } from "vitest";
import { knownDestination, preselect } from "../src/oauth/signin.ts";

const dcr = (redirect_uri: string) => ({ client_id: "c1", client_name: "Claude", kind: "dcr" as const, redirect_uri });

describe("where the access goes", () => {
  it("is known on this computer, in an app on it, at a known agent's site, or for a client its own host vouches for", () => {
    expect(knownDestination(dcr("http://127.0.0.1:33418/callback"))).toBe(true);
    expect(knownDestination(dcr("http://localhost:8080/cb"))).toBe(true);
    expect(knownDestination(dcr("cursor://anysphere.cursor-mcp/oauth/callback"))).toBe(true);
    expect(knownDestination(dcr("https://claude.ai/api/mcp/auth_callback"))).toBe(true);
    expect(knownDestination(dcr("https://chatgpt.com/connector_platform_oauth_redirect"))).toBe(true);
    expect(knownDestination({ ...dcr("https://agent.example/cb"), kind: "cimd", client_id: "https://agent.example/client.json" })).toBe(true);
  });
  it("is unknown for any other site, a look-alike host included", () => {
    expect(knownDestination(dcr("https://evil.example/cb"))).toBe(false);
    expect(knownDestination(dcr("https://claude.ai.evil.example/cb"))).toBe(false);
    expect(knownDestination(dcr("http://claude.ai/cb"))).toBe(false);
    expect(knownDestination(dcr("not a url"))).toBe(false);
  });
});

describe("the access picked before the person chooses", () => {
  it("is Read and set up only while the person sets up and the access goes somewhere known; otherwise none: they choose", () => {
    expect(preselect(true, dcr("http://127.0.0.1:33418/callback"))).toBe("write");
    // no default for anyone else (dry run 2026-11-30: a preselected Read only was kept six times by a person who wanted set up)
    expect(preselect(true, dcr("https://evil.example/cb"))).toBeNull();
    expect(preselect(false, dcr("http://127.0.0.1:33418/callback"))).toBeNull();
  });
});
