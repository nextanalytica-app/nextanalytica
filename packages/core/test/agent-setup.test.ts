/**
 * The setup playbook (agent-setup.ts): one source for the MCP server's instructions while a person sets up, setup.md
 * and the onboarding messages.
 */
import { describe, expect, it } from "vitest";
import { SETUP_STEPS, setupInstructions, setupMarkdown, setupSteps } from "../src/agent-setup.ts";

const MCP = "https://mcp.nextanalytica.app/mcp";

describe("setup playbook", () => {
  it("has the eleven steps, in order", () => {
    expect(SETUP_STEPS.map(s => s.key)).toEqual(["connect", "project", "tag", "people", "server", "check", "build", "release", "app", "domain", "crawlers"]);
  });
  it("the instructions name the tools and the key and consent rules, and never send a person to the web app", () => {
    const t = setupInstructions(MCP, { wizard: false });
    for (const w of ["dev_report", "check_release", "mark_release", "create_project", "check_setup", "make_server_key", "add_domain", "add_app", "never in a committed file", "cookieless until consent", "get_tag's crawlers section"]) expect(t).toContain(w);
    expect(t).not.toContain("Settings");
    expect(t).not.toContain("dashboard");
  });
  it("the markdown holds every step's text, numbered", () => {
    const lines = setupMarkdown(MCP, "https://nextanalytica.app", { wizard: true });
    const md = lines.join("\n");
    SETUP_STEPS.forEach((s, i) => {
      expect(md).toContain(s.text);
      expect(lines.some(l => l.startsWith(`${i + 1}. **${s.title}`))).toBe(true);
    });
    expect(md).toContain(MCP);
  });
  it("without the wizard, no step names it: the agent adds the tag by editing the layout and checks in a browser", () => {
    const off = [setupInstructions(MCP, { wizard: false }), setupMarkdown(MCP, "https://nextanalytica.app", { wizard: false }).join("\n"), ...setupSteps({ wizard: false }).map(s => s.text)].join("\n");
    expect(off).not.toMatch(/wizard|npx/i);
    expect(setupInstructions(MCP, { wizard: false })).toMatch(/script line.*layout/);
  });
  it("the static pages name the wizard: it is on npm", () => {
    expect(SETUP_STEPS).toEqual(setupSteps({ wizard: true }));
  });
  it("once it is published, the tag and check steps name the wizard", () => {
    const on = setupSteps({ wizard: true });
    expect(on.find(s => s.key === "tag")!.text).toMatch(/wizard command/);
    expect(on.find(s => s.key === "check")!.text).toMatch(/wizard's check command/);
    expect(setupInstructions(MCP, { wizard: true })).toMatch(/wizard/);
    expect(setupMarkdown(MCP, "https://nextanalytica.app", { wizard: true }).join("\n")).toMatch(/wizard/);
  });
  it("a self-host's playbook drops the mobile app step (the React Native SDK has our host built in); the default keeps it", () => {
    const off = [setupInstructions(MCP, { wizard: false, mobile: false }), setupMarkdown(MCP, "https://example.com", { wizard: false, mobile: false }).join("\n"), ...setupSteps({ wizard: false, mobile: false }).map(s => s.text)].join("\n");
    expect(off).not.toMatch(/React Native|Expo|add_app/);
    expect(setupSteps({ wizard: false, mobile: false }).map(s => s.key)).not.toContain("app");
    expect(setupSteps({ wizard: true })).toEqual(setupSteps({ wizard: true, mobile: true }));
    expect(setupSteps({ wizard: true }).map(s => s.key)).toContain("app");
  });
});
