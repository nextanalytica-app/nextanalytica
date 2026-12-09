/**
 * The MCP server without ee/ (billing and the survey's tool): the open default reads nothing, refuses nothing and has no survey tool.
 */
import { readFileSync } from "node:fs";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { NO_CONNECTOR_EXTRAS } from "@nextanalytica/core/connectors";
import { NO_FEATURE, OPEN_MCP } from "../src/ee.ts";

describe("OPEN_MCP", () => {
  it("the open default reads nothing", async () => {
    const pool = new Proxy({}, { get() { throw new Error("the open default must not touch the database"); } }) as pg.Pool;
    const ent = OPEN_MCP.entitlements(pool, { enforce: true });
    expect(ent.enforced).toBe(false);
    await expect(ent.check("p", "stack_connectors")).resolves.toEqual({ ok: true });
  });
  it("without ee/ the server is given no feature", () => { expect(OPEN_MCP.scheduledSkills).toBe(NO_FEATURE); expect(OPEN_MCP.conversionSurvey).toBe(NO_FEATURE); });
  it("the entry's features reach every server", () => {
    expect(readFileSync(new URL("../src/main.ts", import.meta.url), "utf8")).toMatch(/createApp\(\{[^\n]*[{,]\s*ee\s*[,}]/); // the entry itself, beside its entitlements
    expect(readFileSync(new URL("../src/app.ts", import.meta.url), "utf8")).toMatch(/buildServer\(\{[^\n]*\bee: o\.ee\b/);
  });

  it("without ee/ no connector row and no connector rule is added", () => expect(OPEN_MCP.stackConnectors).toBe(NO_CONNECTOR_EXTRAS));
  it("main.ts hands ee/'s connector rows and rule to the store", () =>
    expect(readFileSync(new URL("../src/main.ts", import.meta.url), "utf8")).toMatch(/new Store\(global, \{[\s\S]*?\}, ee\.stackConnectors\)/));
});
