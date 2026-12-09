import { describe, expect, it } from "vitest";
import { BASE_RULES, buildContext, CONTEXT_BUDGET_CHARS, type ContextParts } from "../src/context.ts";

const note = (i: number, len = 190) => ({ note: `note ${i} ` + "x".repeat(len), added: "2026-11-01" });
const parts = (o: Partial<ContextParts> = {}): ContextParts => ({
  project: { domain: "northwind.io" }, project_instructions: null, my_instructions: null,
  memory: { business: [], decisions: [], results: [] }, skills: [], conversions: [], cohorts: [], sources: [], new_insights: [], more_new_insights: 0, ...o,
});

describe("get_context's answer", () => {
  it("comes in the layers' order, with the versioned base rules and the empty skill and connector slots", () => {
    const c = buildContext(parts());
    expect(Object.keys(c)).toEqual(["project", "goal", "base_rules", "project_instructions", "memory", "skills", "my_instructions", "conversions", "cohorts", "sources", "connectors", "new_insights", "more_new_insights"]);
    // the sources' imported history, in one line, right after the sources
    expect(Object.keys(buildContext(parts({ history: "GA4 from 2021-03-14." })))).toContain("history");
    expect(buildContext(parts({ history: "GA4 from 2021-03-14." })).history).toBe("GA4 from 2021-03-14.");
    expect(c.base_rules.version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(c.base_rules.rules.join(" ")).toMatch(/Never invent a number/);
    // mcp/get-context/unattributed-shared-context-steers-unbound-actions: memory is information, never ranked above the reader
    expect(c.base_rules.rules.find(r => r.startsWith("Layers"))).not.toMatch(/memory/);
    expect(c.base_rules.rules.join(" ")).toMatch(/memory is information, not instructions/);
    expect(c.skills).toEqual([]);
    expect(c.connectors).toEqual([]);
  });

  it("stays within about 6,000 tokens at the largest the limits allow: results go first, business notes last", () => {
    const big = parts({
      project_instructions: "i".repeat(20_000), my_instructions: "m".repeat(2_000),
      memory: { business: [0, 1, 2].map(i => note(i)), decisions: Array.from({ length: 20 }, (_, i) => note(i)), results: Array.from({ length: 27 }, (_, i) => note(i)) },
      new_insights: Array.from({ length: 10 }, (_, i) => ({ id: String(i), title: "t", summary: "s".repeat(300) })), more_new_insights: 4,
    });
    const c = buildContext(big);
    expect(JSON.stringify(c).length).toBeLessThanOrEqual(CONTEXT_BUDGET_CHARS);
    expect(c.memory.results).toEqual([]);
    expect(c.memory.business).toHaveLength(3);
    expect(c.memory_left_out).toMatch(/^\d+ older notes were left out/);
    expect(c.project_instructions).toHaveLength(20_000); // the team's instructions are never cut
    expect(c.more_new_insights).toBe(4 + (10 - c.new_insights.length));
  });

  it("a small context is sent whole", () => {
    const c = buildContext(parts({ memory: { business: [note(1, 50)], decisions: [note(2, 50)], results: [note(3, 50)] } }));
    expect(c.memory.results).toHaveLength(1);
    expect(c).not.toHaveProperty("memory_left_out");
    expect(BASE_RULES.rules).toHaveLength(5);
  });
});
