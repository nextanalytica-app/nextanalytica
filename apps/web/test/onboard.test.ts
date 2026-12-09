/**
 * The onboarding messages (lib/tag.ts): pasting one again into a connected agent must not break it, and nothing they
 * set up can get stuck. The setup message signs in in the browser (no key in a client's settings, which would stop it
 * from ever offering the sign-in again); it checks first, never removes a working server, and repairs a broken one.
 */
import { describe, expect, it } from "vitest";
import { SETUP_STEPS } from "@nextanalytica/core/agent-setup";
import { askText, FW, keyText, onboardText, PASTE_WHERE, pasteWhere, sdkInit, serverKeyExample } from "../src/lib/tag.ts";
import cloud from "./fixtures/cloud-snippets.json";

describe("onboarding messages", () => {
  const key = "na_key_" + "a".repeat(32);
  it("setup: signs in in the browser, with no key; checks for the tools first and never removes a working server", () => {
    const m = onboardText("shop.io");
    expect(m).not.toMatch(/na_key_|Authorization/);
    expect(m.indexOf("Check first")).toBeLessThan(m.indexOf("claude mcp add"));
    expect(m).toContain("claude mcp add --scope user --transport http nextanalytica https://mcp.nextanalytica.app/mcp");
    expect(m).toContain("/mcp and sign in");
    expect(m).toContain("Never remove or add again a nextanalytica server that works");
    expect(m).toContain("Add custom connector");
    expect(m).toContain('start a new session and say "Call get_context for shop.io"');
  });
  it("setup repairs a server that is there but doesn't work (its key revoked or expired): remove it, add it again without a key", () => {
    const m = onboardText("shop.io");
    expect(m).toMatch(/doesn't work \(a 401, or only a reconnect tool/);
    expect(m).toContain("claude mcp remove nextanalytica");
  });
  it("setup carries the shared playbook for a project that exists (no create_project), and still no key", () => {
    const m = onboardText("shop.io");
    for (const s of SETUP_STEPS.filter(s => s.key !== "connect" && s.key !== "project")) expect(m).toContain(s.text);
    expect(m).not.toContain("Call create_project");
    expect(m).not.toMatch(/na_key_|Authorization/);
    expect(m.match(/^2\. /gm)).toHaveLength(1);
  });
  it("a key, only for a server or a script where nobody can sign in, says so and is shown once", () => {
    const m = keyText(key);
    expect(m).toContain(`Authorization: Bearer ${key}`);
    expect(m).toMatch(/no browser/);
    expect(m).toMatch(/shown once/);
  });
  it("once connected: no key, nothing to install, and where to go if this agent has no tools", () => {
    const m = askText("shop.io");
    expect(m).not.toMatch(/na_key_|claude mcp add|remove/);
    expect(m).toContain("call get_context for shop.io");
    expect(m).toContain("copy Install with your agent there");
  });
});

describe("the messages name our hosts by default", () => {
  it("with no host passed, every snippet and message is what the cloud has always had (fixture made from the code before Task 7)", () => {
    expect(Object.fromEntries(Object.entries(FW).map(([k, v]) => [k, v.code("na_x")]))).toEqual(cloud.fw);
    expect(sdkInit("na_x")).toBe(cloud.sdkInit);
    expect(onboardText("shop.io")).toBe(cloud.onboardText);
    expect(keyText("na_agent_x")).toBe(cloud.keyText);
    expect(serverKeyExample("na_agent_x")).toBe(cloud.serverKeyExample);
    expect(PASTE_WHERE).toEqual(cloud.pasteWhere);
    for (const id of Object.keys(cloud.pasteWhere)) expect(pasteWhere(id, false)).toBe((cloud.pasteWhere as Record<string, string>)[id]);
  });
});

describe("a self-host's messages name its own", () => {
  const mcp = "https://mcp.example.com/mcp";
  it("the setup message names the install's MCP address and app, and no wizard", () => {
    const m = onboardText("shop.io", { mcp, app: "https://example.com", wizard: false, mobile: false });
    expect(m).toContain(`claude mcp add --scope user --transport http nextanalytica ${mcp}`);
    expect(m).not.toMatch(/mcp\.nextanalytica\.app|dash\.nextanalytica\.app|@nextanalytica\/wizard|React Native|Expo/);
  });
  it("a key's message names it too", () => {
    const m = keyText("na_agent_x", mcp);
    expect(m).toContain(mcp);
    expect(m).not.toContain("mcp.nextanalytica.app");
  });
});
