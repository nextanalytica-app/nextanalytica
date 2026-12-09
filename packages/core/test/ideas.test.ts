import { describe, expect, it } from "vitest";
import { BUILTIN_SKILLS } from "../src/skills.ts";
import { checkAgentIdea, fits, IDEA_KINDS, IDEA_LIMITS, IDEAS, THUMBS } from "../src/ideas.ts";

const facts = { knows: false, sources: [], connectors: [], skills: [], keepDays: 30 };

describe("the idea catalogue (IDEAS.md)", () => {
  it("every idea keeps the field rules: title ≤ 28, grey line ≤ 32, no full stops, a known kind and thumb", () => {
    expect(new Set(IDEAS.map(x => x.id)).size).toBe(IDEAS.length);
    for (const x of IDEAS) {
      expect(IDEA_KINDS).toContain(x.kind);
      expect(x.q.length, x.id).toBeLessThanOrEqual(IDEA_LIMITS.title);
      expect(x.sub.length, x.id).toBeLessThanOrEqual(IDEA_LIMITS.sub);
      expect(x.q, x.id).not.toMatch(/[.?]$/);
      expect(x.sub, x.id).not.toMatch(/\.$/);
      expect(`${x.q} ${x.sub}`, x.id).not.toMatch(/\byour AI\b|·/);
      if (x.act === "copy") { expect(THUMBS, x.id).toContain(x.thumb); expect(x.prompt!("northwind.io"), x.id).toContain("northwind.io"); }
      else expect(x.to, x.id).toMatch(/^(knows|skills|sk:[a-z0-9-]+)$/);
    }
  });

  it("watch cards open skills that exist", () => {
    for (const x of IDEAS.filter(i => i.to?.startsWith("sk:"))) expect(BUILTIN_SKILLS.map(b => b.slug), x.id).toContain(x.to!.slice(3));
  });

  it("conditions: knows, sources, connectors, skills and kept days", () => {
    expect(fits(undefined, facts)).toBe(true);
    expect(fits("!knows", facts)).toBe(true);
    expect(fits("knows", facts)).toBe(false);
    expect(fits("src:gads|meta", { ...facts, sources: ["meta"] })).toBe(true);
    expect(fits("mcp:linear", facts)).toBe(false);
    expect(fits("!skill:weekly-check-up", { ...facts, skills: ["weekly-check-up"] })).toBe(false);
    expect(fits("keep:60", facts)).toBe(false);
    expect(fits("keep:60 !knows", { ...facts, keepDays: 90 })).toBe(true);
    // a fresh project: one idea of every kind fits
    for (const k of IDEA_KINDS) expect(IDEAS.some(x => x.kind === k && fits(x.when, facts)), k).toBe(true);
  });
});

describe("ideas from the agent (suggest_ideas)", () => {
  const good = { kind: "fix", q: "Fix the Black Friday banner", sub: "It hides the demo button", thumb: "phone", prompt: "Make the banner smaller on phones." };
  it("keeps what fits, trims a full stop", () => {
    expect(checkAgentIdea({ ...good, q: "Fix the Black Friday banner." })).toMatchObject({ ok: true, idea: { q: "Fix the Black Friday banner", when: null } });
  });
  it("drops what doesn't, saying why", () => {
    expect(checkAgentIdea({ ...good, kind: "ask" })).toMatchObject({ ok: false, why: expect.stringMatching(/kind/) });
    expect(checkAgentIdea({ ...good, q: "x".repeat(29) })).toMatchObject({ ok: false, why: expect.stringMatching(/title/) });
    expect(checkAgentIdea({ ...good, sub: "x".repeat(33) })).toMatchObject({ ok: false, why: expect.stringMatching(/grey line/) });
    expect(checkAgentIdea({ ...good, thumb: "rocket" })).toMatchObject({ ok: false, why: expect.stringMatching(/thumb/) });
    expect(checkAgentIdea({ ...good, prompt: "" })).toMatchObject({ ok: false });
    expect(checkAgentIdea({ ...good, when: "admin" })).toMatchObject({ ok: false, why: expect.stringMatching(/when/) });
  });
});
