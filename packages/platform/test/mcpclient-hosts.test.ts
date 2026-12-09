import { describe, expect, it } from "vitest";
import { clientFor, needsRegistration } from "../src/mcpclient.ts";

/** Connector sign-ins across hosts (regional app servers): a registration made for dash keeps working after eu. opens. */
describe("our client registration at a tool's sign-in server", () => {
  const dash = "https://dash.example/api/connectors/callback", eu = "https://eu.example/api/connectors/callback";
  it("registers again when the kept one doesn't name this host's callback", () => {
    expect(needsRegistration(null, eu)).toBe(true);
    expect(needsRegistration({ client_id: "c1", redirect_uris: [dash] }, eu)).toBe(true);
    expect(needsRegistration({ client_id: "c2", redirect_uris: [dash, eu] }, eu)).toBe(false);
    expect(needsRegistration({ client_id: "c0" }, eu)).toBe(true);
  });
  it("a token keeps refreshing with the client that got it, after a new registration replaced the kept one", () => {
    expect(clientFor({ client_id: "c2", redirect_uris: [eu] }, "c1")).toEqual({ client_id: "c1" });
    const same = { client_id: "c2", redirect_uris: [eu] };
    expect(clientFor(same, "c2")).toBe(same);
    expect(clientFor(null, "c1")).toEqual({ client_id: "c1" });
  });
});
