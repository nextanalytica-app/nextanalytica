/**
 * The App API without ee/ (billing, the sources ee/ adds, the Shopify app and the survey): the open default reads nothing, mounts
 * nothing and deletes with nothing to end.
 */
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import express from "express";
import type pg from "pg";
import { describe, expect, it } from "vitest";
import { NO_CONNECTOR_EXTRAS } from "@nextanalytica/core/connectors";
import { DevMailer } from "@nextanalytica/auth";
import { MemoryEdgeKeys } from "@nextanalytica/platform/edge-keys";
import { createApi } from "../src/app.ts";
import { NO_CONVERSION_SURVEY, NO_SCHEDULED_SKILLS, NO_SOURCE_KINDS, OPEN_API } from "../src/ee.ts";

/** Postgres, answering every query with no rows: building the app reads no database. */
const query = async () => ({ rows: [], rowCount: 0 });
const pool = { query, connect: async () => ({ query, release: () => {} }) } as unknown as pg.Pool;

/** Serves an app on loopback for `f`, and closes it after. */
async function serving(app: express.Express, f: (base: string) => Promise<void>) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(r => server.once("listening", () => r()));
  try { await f(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); } finally { server.close(); }
}

describe("OPEN_API", () => {
  it("the open default reads nothing and mounts nothing", async () => {
    const pool = new Proxy({}, { get() { throw new Error("the open default must not touch the database"); } }) as pg.Pool;
    const ent = OPEN_API.entitlements(pool, { enforce: true });
    expect(ent.enforced).toBe(false);
    await expect(ent.check("p", "ad_sources")).resolves.toEqual({ ok: true });

    const billing = OPEN_API.billing({} as never, { enforce: true });
    const app = express();
    billing.mountRaw(app);
    billing.mount(app, { signedIn: () => () => { throw new Error("no route may be mounted"); }, p: (req, k) => String(req.params[k]) });
    await serving(app, async base => {
      expect((await fetch(`${base}/api/billing/webhook`, { method: "POST", body: "{}" })).status).toBe(404);
      expect((await fetch(`${base}/api/billing`)).status).toBe(404);
    });

    await expect((await OPEN_API.billing({} as never, { enforce: true }).beforeDelete("p"))()).resolves.toBeUndefined();
  });

  it("without ee/ no source kind is added", () => expect(OPEN_API.sources({} as never)).toBe(NO_SOURCE_KINDS));

  it("without ee/ a project has no survey part and no survey route is mounted", async () => {
    expect(OPEN_API.conversionSurvey).toBe(NO_CONVERSION_SURVEY);
    expect(NO_CONVERSION_SURVEY.output(new Date())).toEqual({});
    await expect(NO_CONVERSION_SURVEY.triggers({} as never, "p", new Date())).resolves.toEqual([]);
    const app = express();
    NO_CONVERSION_SURVEY.mountInternal(app, { internal: () => () => { throw new Error("no route may be mounted"); }, json: () => {}, projects: {} as never } as never);
    NO_CONVERSION_SURVEY.mount(app, { signedIn: () => () => { throw new Error("no route may be mounted"); }, p: (req, k) => String(req.params[k]), projects: {} as never });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>(r => server.once("listening", () => r()));
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      expect((await fetch(`${base}/api/projects/p/survey`, { method: "PUT", body: "{}" })).status).toBe(404);
      expect((await fetch(`${base}/api/internal/projects/p/survey`, { method: "POST", body: "{}" })).status).toBe(404);
    } finally { server.close(); }
  });

  it("the support script gives its projects the loaded entry's survey, or retention would drop it from the edge", () => {
    const script = readFileSync(new URL("../scripts/support.ts", import.meta.url), "utf8");
    expect(script).toMatch(/const ee = \(await loadEe<ApiEe>\("api"\)\) \?\? undefined/);
    expect(script).toMatch(/new Projects\(\{[^\n]*\bsurvey: ee\?\.conversionSurvey\b/);
  });
  it("without ee/ no connector row and no connector rule is added", () => expect(OPEN_API.stackConnectors).toBe(NO_CONNECTOR_EXTRAS));
  it("the app hands ee/'s connector rows and rule to Connectors", () =>
    expect(readFileSync(new URL("../src/app.ts", import.meta.url), "utf8")).toMatch(/new Connectors\(projects, \{[^}]*\bextras: ee\.stackConnectors\b/));

  it("without ee/ nothing is mounted for schedules and a switch adds nothing", async () => {
    const s = OPEN_API.scheduledSkills({} as never, { master: Buffer.alloc(32) });
    expect(s).toBe(NO_SCHEDULED_SKILLS);
    const app = { put() { throw new Error("mounted"); }, get() { throw new Error("mounted"); }, post() { throw new Error("mounted"); }, delete() { throw new Error("mounted"); } };
    s.mountSchedule(app as never, {} as never); s.mountRunner(app as never, {} as never);
    await expect(s.switchedOn({ query: () => { throw new Error("touched"); } } as never, {} as never)).resolves.toBeUndefined();
  });
  it("the app hands the entry's part to the skills and mounts it at its two places", () => {
    const text = readFileSync(new URL("../src/app.ts", import.meta.url), "utf8");
    expect(text).toMatch(/new Skills\(projects, \{ switchedOn: scheduled\.switchedOn \}\)/);
    expect(text.indexOf("scheduled.mountSchedule(")).toBeGreaterThan(text.indexOf('skills/:skillId/on"'));
    expect(text.indexOf("scheduled.mountRunner(")).toBeGreaterThan(text.indexOf('"/api/projects/:id/weekly-email"'));
  });

  it("without ee/ the Shopify app's routes aren't there: each answers as an address that never was", async () => {
    const { app } = createApi({ global: pool, regions: { eu: pool }, edge: new MemoryEdgeKeys(), mailer: new DevMailer(true), publicUrl: new URL("http://localhost:5173"),
      runner: { master: Buffer.alloc(32) } });
    await serving(app, async base => {
      const ask = async (method: string, path: string, origin?: string) => {
        const r = await fetch(base + path, { method, headers: { "content-type": "application/json", ...(origin ? { origin } : {}) }, body: method === "POST" ? "{}" : undefined });
        return `${r.status} ${await r.text()}`;
      };
      const ours = "http://localhost:5173"; // a request from our own pages passes the page check
      const NOT_THERE = '404 {"error":"No such endpoint."}';
      expect(await ask("GET", "/api/shopify/status", ours)).toBe(NOT_THERE);
      expect(await ask("GET", "/api/shopify/status")).toBe(NOT_THERE);
      for (const [method, path] of [["GET", "/api/shopify/status"], ["POST", "/api/shopify/link"], ["POST", "/api/shopify/webhooks"], ["POST", "/api/shopify/unlink"]] as const) {
        expect(await ask(method, path, ours), `${method} ${path}`).toBe(await ask(method, "/api/shopify/never", ours));
        expect(await ask(method, path), `${method} ${path}, from elsewhere`).toBe(await ask(method, "/api/shopify/never")); // the page check answers first, as on any address
      }
      const project = "00000000-0000-7000-8000-000000000001";
      expect(await ask("POST", `/api/projects/${project}/shopify/code`, ours)).toBe(await ask("POST", `/api/projects/${project}/never/code`, ours));
    });
  });

  it("the open default gives the app routes that mount nothing", async () => {
    const routes = OPEN_API.shopifyApp({} as never, {} as never);
    const app = express();
    routes.mountRaw(app);
    routes.mount(app, { signedIn: () => () => { throw new Error("no route may be mounted"); }, p: (req, k) => String(req.params[k]) });
    await serving(app, async base => {
      expect((await fetch(`${base}/api/shopify/status`)).status).toBe(404);
      expect((await fetch(`${base}/api/shopify/webhooks`, { method: "POST", body: "{}" })).status).toBe(404);
      expect((await fetch(`${base}/api/projects/p/shopify/code`, { method: "POST", body: "{}" })).status).toBe(404);
    });
  });

  it("main.ts loads ee/'s API entry and hands it to the app: without that line the cloud would run open", () => {
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    expect(main).toMatch(/^const ee = \(await loadEe<ApiEe>\("api"\)\)/m);
    const call = main.slice(main.indexOf("createApi({"), main.indexOf("\n});", main.indexOf("createApi({")));
    expect(call).toMatch(/^\s+ee,/m);
  });
});
