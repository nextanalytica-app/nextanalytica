/**
 * What a build's own part adds to the MCP server: tools at a named place in the list, each with its steering class, and
 * words at named places. The servers here have nothing behind them, as the saved tool list (toollist.ts) is built.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ToolClass } from "@nextanalytica/core/steering";
import { describe, expect, it } from "vitest";
import { cloudOnly, NO_FEATURE, wordsAt, type McpFeatures, type McpTools } from "../src/ee.ts";
import { buildServer, type Deps } from "../src/tools.ts";
import { json, ro } from "../src/tools/kit.ts";

/** Every feature, the ones not given as the open build has them. */
const F = (p: Partial<McpFeatures>): McpFeatures => ({ scheduledSkills: NO_FEATURE, conversionSurvey: NO_FEATURE, ...p });

const build = (ee: Partial<McpFeatures> | undefined) => {
  const nothing = new Proxy({}, { get: () => async () => undefined });
  return buildServer({ store: nothing, ch: {}, memberId: "features", tagPackage: false, ee: ee && F(ee) } as unknown as Deps);
};

/** A client on a server built with these features; closed by `done`. */
async function connected(ee: Partial<McpFeatures> | undefined) {
  const server = build(ee);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "features", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, done: async () => { await client.close(); await server.close(); } };
}

const listed = async (ee: Partial<McpFeatures> | undefined) => {
  const { client, done } = await connected(ee);
  try { return (await client.listTools()).tools.map(t => t.name); } finally { await done(); }
};

const probe = (name: string, cls: ToolClass = {}): McpTools => ({ after: "suggest_ideas", classes: { [name]: cls },
  register: k => { k.s.registerTool(name, { title: "Probe", description: "A probe.", inputSchema: {}, annotations: ro }, async () => json({ run: [...k.classes.run] })); } });

describe("a feature's tools", () => {
  it("take their place right after the tool they name, registered with the kit", async () => {
    const names = await listed({ scheduledSkills: { tools: [probe("probe_a"), { ...probe("probe_b"), after: "probe_a" }] } });
    expect(names.slice(names.indexOf("suggest_ideas"), names.indexOf("suggest_ideas") + 3)).toEqual(["suggest_ideas", "probe_a", "probe_b"]);
  });
  it("without a feature the list is core's", async () => {
    expect(await listed({ scheduledSkills: NO_FEATURE })).toEqual(await listed(undefined));
    expect(await listed({ scheduledSkills: {} })).toEqual(await listed(undefined)); // an empty feature adds no tool either
  });
  it("each feature's sets take their own places", async () => {
    const names = await listed({ scheduledSkills: { tools: [probe("probe_a")] }, conversionSurvey: { tools: [{ ...probe("probe_b"), after: "set_conversions" }] } });
    expect(names[names.indexOf("suggest_ideas") + 1]).toBe("probe_a");
    expect(names[names.indexOf("set_conversions") + 1]).toBe("probe_b");
  });
  it("a place that names no tool fails the build", () =>
    expect(() => build({ scheduledSkills: { tools: [{ ...probe("probe_a"), after: "no_such_tool" }] } })).toThrow('mcp: no tool "no_such_tool" for ee\'s tools to follow'));
  it("a set whose classes don't name exactly its tools fails the build", () => {
    expect(() => build({ scheduledSkills: { tools: [{ ...probe("probe_a"), classes: {} }] } })).toThrow("mcp: probe_a is registered without a steering class");
    expect(() => build({ scheduledSkills: { tools: [{ ...probe("probe_a"), classes: { probe_a: {}, gone: {} } }] } })).toThrow("mcp: a steering class for gone, which is no tool");
  });
  it("the kit carries the build's classes", async () => {
    const { client, done } = await connected({ scheduledSkills: { tools: [probe("probe_a", { run: true })] } });
    try {
      const r = await client.callTool({ name: "probe_a", arguments: {} }) as { content: { text: string }[] };
      const run = (JSON.parse(r.content[0]!.text) as { run: string[] }).run;
      expect(run.at(-1)).toBe("probe_a");
    } finally { await done(); }
  });
});

describe("a feature's words", () => {
  it("are said at their place, and nothing is said there without them", () => {
    expect(wordsAt(undefined, "guide.after_yes")).toBe("");
    expect(wordsAt(F({ scheduledSkills: { words: { "guide.after_yes": " Said." } } }), "guide.after_yes")).toBe(" Said.");
    expect(wordsAt(undefined, "guide.changes")).toBe("");
    expect(wordsAt(F({ conversionSurvey: { words: { "guide.changes": " Said." } } }), "guide.changes")).toBe(" Said.");
    expect(wordsAt(F({ scheduledSkills: { words: { "guide.changes": " One." } }, conversionSurvey: { words: { "guide.changes": " Two." } } }), "guide.changes")).toBe(" One. Two.");
  });
  it("the money features a build has no part for", () => {
    expect(cloudOnly()).toEqual(["scheduled_skills", "conversion_survey"]);
    expect(cloudOnly(F({ scheduledSkills: { tools: [] } }))).toEqual(["conversion_survey"]);
    expect(cloudOnly(F({ conversionSurvey: { tools: [] } }))).toEqual(["scheduled_skills"]);
  });
});
