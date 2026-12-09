/**
 * The worker without ee/ (billing): the open default reads nothing, gates nothing and counts no meter.
 */
import { readFileSync } from "node:fs";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { NO_SCHEDULED_SKILLS, NO_SOURCES, OPEN_BILLING, OPEN_WORKER, syncGate } from "../src/ee.ts";
import { handlers } from "../src/schedule.ts";

describe("OPEN_WORKER", () => {
  it("the open default reads nothing, gates nothing and counts no meter", async () => {
    const pool = new Proxy({}, { get() { throw new Error("the open default must not touch the database"); } }) as pg.Pool;
    const b = OPEN_WORKER.billing(pool, { enforce: true });
    expect(b.enforced).toBe(false);
    await expect(b.gate("p", "ad_sources", { ad_accounts: 9 })).resolves.toBe(true);
    await expect(b.money(["p"])).resolves.toEqual(new Set());
    await expect(b.afterCount({ scheduler: pool, ch: pool as never, mailer: pool as never, appUrl: "http://localhost", now: new Date(), events: [] })).resolves.toEqual({ meters: 0, emails: 0 });
    expect(syncGate(OPEN_BILLING)).toBeUndefined();
  });
  it("without ee/ the worker is given no more adapters", () => {
    expect(OPEN_WORKER.sources).toBe(NO_SOURCES);
    expect(NO_SOURCES).toEqual({ adapters: {} });
  });
  it("the worker hands the entry's sources to its handlers", () =>
    expect(readFileSync(new URL("../src/main.ts", import.meta.url), "utf8")).toMatch(/const h = handlers\(\{.*\bsources: ee\.sources\b/));
  it("without ee/ the worker keeps and purges nothing of its own and has no job of its own", () => {
    expect(NO_SOURCES.keep).toBeUndefined();
    expect(NO_SOURCES.purge).toBeUndefined();
    expect(Object.keys(handlers({} as never, {} as never, {} as never))).not.toContain("shopify_redact");
  });
  const clash = (kind: string) => () => handlers({ sources: { adapters: {}, jobs: () => ({ [kind]: async () => "mine" }) } } as never, {} as never, {} as never);
  it("a build's job named like a core handler before its place fails at start", () =>
    expect(clash("source_purge")).toThrow("ee/ job kind source_purge is core's"));
  it("a build's job named like a core handler after its place fails at start", () =>
    expect(clash("usage")).toThrow("ee/ job kind usage is core's"));
  it("a job kind the build adds is handled, at the place the redaction job had", () => {
    const h = handlers({ sources: { adapters: {}, jobs: () => ({ shopify_redact: async () => "mine" }) } } as never, {} as never, {} as never);
    const kinds = Object.keys(h);
    expect(kinds.indexOf("shopify_redact")).toBe(kinds.indexOf("source_purge") + 1);
    expect(kinds.indexOf("connector_revoke")).toBe(kinds.indexOf("shopify_redact") + 1);
  });
  it("the handlers hand the build's redaction and purge on", () => {
    const text = readFileSync(new URL("../src/schedule.ts", import.meta.url), "utf8");
    expect(text.match(/keep: db\.sources\?\.keep/g)?.length).toBe(2); // the hourly pass and the sync after a connect
    expect(text).toMatch(/own: db\.sources\?\.purge/);
  });
  it("without ee/ the worker is given no job of scheduled skills", () => {
    expect(OPEN_WORKER.scheduledSkills).toBe(NO_SCHEDULED_SKILLS);
    expect(NO_SCHEDULED_SKILLS.jobs({} as never)).toEqual([]);
  });
  it("the worker hands the entry's jobs to its handlers and its schedules to the leader", () => {
    const text = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    expect(text).toMatch(/const h = handlers\(\{.*\bscheduledSkills: ee\.scheduledSkills\b/);
    expect(text).toMatch(/schedules: schedulesWith\(ee\.scheduledSkills\.schedules\)/);
  });
});
