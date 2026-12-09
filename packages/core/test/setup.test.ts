/**
 * Help for a source not set up yet (setup.ts): every source a project can connect gets a message for the person's
 * agent, about the project's own site, that leaves sign-in, billing and identity to the person and comes back to Connections.
 */
import { describe, expect, it } from "vitest";
import { SETUP_KINDS, sourceSetup } from "../src/setup.ts";
import { SOURCES } from "../src/sources.ts";

const openable = SOURCES.filter(s => s.signIn !== "other");

describe("setting up a source", () => {
  it("every source a project can connect has its own steps", () => {
    for (const s of openable) expect(SETUP_KINDS, s.kind).toContain(s.kind);
  });
  it("each message is about the project's site, keeps the person's steps theirs, and ends back in Connections", () => {
    for (const kind of [...SETUP_KINDS, "linear"]) {
      const h = sourceSetup(kind, "shop.io")!;
      expect(h.line.length, kind).toBeLessThanOrEqual(60);
      expect(h.prompt, kind).toContain("shop.io");
      expect(h.prompt, kind).toMatch(/my steps?\b/);
      expect(h.prompt, kind).toContain("\n1. Check first: ");
      expect(h.prompt.trimEnd().split("\n").at(-1), kind).toMatch(/Connections, .+\.$/);
      expect(h.prompt, kind).not.toMatch(/undefined|\$\{/);
    }
  });
  it("the steps are numbered in order, and a skip points at a step that exists", () => {
    for (const kind of SETUP_KINDS) {
      const lines = sourceSetup(kind, "shop.io")!.prompt.split("\n").slice(1);
      lines.forEach((l, i) => expect(l.startsWith(`${i + 1}. `), `${kind} ${i}`).toBe(true));
      for (const [, n] of sourceSetup(kind, "shop.io")!.prompt.matchAll(/go to step (\d)/g)) expect(Number(n)).toBeLessThanOrEqual(lines.length);
    }
  });
  it("a source we don't know has no help; one without its own steps gets the general message", () => {
    expect(sourceSetup("nope", "shop.io")).toBeUndefined();
    expect(sourceSetup("linear", "shop.io")!.prompt).toContain("Help me set up Linear for shop.io");
  });
  it("Search Console: asks DNS or a tag first, says what each covers, and handles both", () => {
    const p = sourceSetup("gsc", "shop.io")!.prompt;
    expect(p.indexOf("Ask me how to prove the site is mine")).toBeLessThan(p.indexOf("Signing in to Google is my step"));
    expect(p).toContain("covers every address under shop.io");
    expect(p).toContain("URL-prefix property for https://shop.io/ only");
    expect(p).toContain("For DNS: Domain, type shop.io");
    expect(p).toContain("For a tag: URL prefix, type https://shop.io/, choose HTML tag");
    expect(p).toContain("not added later by JavaScript");
    expect(p).toContain("dig TXT shop.io");
  });
});
