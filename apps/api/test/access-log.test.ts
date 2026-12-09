/** The access log: one line on stdout when a signed-in person reads a project through the App API, ids only. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { DevMailer } from "@nextanalytica/auth";
import { MemoryEdgeKeys } from "@nextanalytica/platform/edge-keys";
import { createApi } from "../src/app.ts";

const P = "22222222-2222-4222-8222-222222222222", M = "11111111-1111-4111-8111-111111111111", SID = "44444444-4444-4444-8444-444444444444";
const EMAIL = "owner@example.com";

/** Postgres, faked by what each query reads: the session, the person's role on P, the project's row. No database. */
function rows(sql: string): unknown[] {
  if (sql.includes("FROM auth_session")) return [{ member_id: M, email: EMAIL, name: "Olga Owner" }];
  if (sql.includes("FROM project_registry")) return [{ project_id: P, num: 1, name: "Shop", domain: "shop.example", region: "eu", role: "owner" }];
  if (sql.includes("FROM project WHERE")) return [{ tz: "UTC", domain: "shop.example" }];
  return [];
}
const query = async (sql: string) => ({ rows: rows(sql), rowCount: 0 });
const pool = { query, connect: async () => ({ query, release: () => {} }) } as unknown as pg.Pool;

let server: Server, base: string;
beforeAll(async () => {
  const { app } = createApi({ global: pool, regions: { eu: pool }, edge: new MemoryEdgeKeys(), mailer: new DevMailer(), publicUrl: new URL("http://localhost:5173"), runner: { master: Buffer.alloc(32) } });
  server = createServer(app);
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>(r => server.close(() => r())));

let out: MockInstance<typeof console.log>;
beforeEach(() => { out = vi.spyOn(console, "log").mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());
const written = () => out.mock.calls.map(c => String(c[0]));
const lines = () => written().map(l => JSON.parse(l) as Record<string, unknown>).filter(l => l.msg === "data_access");
/** The line is written once the answer is sent: a moment after the client has it. */
const settle = () => new Promise(r => setTimeout(r, 20));
const get = async (path: string, cookie = `na_session=${SID}`) => { const r = await fetch(base + path, { headers: { cookie } }); await r.text(); await settle(); return r.status; };

describe("the access log", () => {
  it("writes one line when a person reads a project: who, which project, the route, the answer and when", async () => {
    expect(await get(`/api/projects/${P}/weekly-email`)).toBe(200);
    expect(lines()).toEqual([{
      at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/), level: "info", msg: "data_access",
      via: "web", route: "/api/projects/:id/weekly-email", project_id: P, member_id: M, result: "ok",
    }]);
  });

  it("never writes the person's address, name or session", async () => {
    await get(`/api/projects/${P}/weekly-email`);
    const all = written().join("\n");
    for (const s of [EMAIL, "Olga Owner", SID]) expect(all).not.toContain(s);
  });

  it("logs a project the person can't open as refused", async () => {
    expect(await get("/api/projects/not-a-project/weekly-email")).toBe(404);
    expect(lines()).toMatchObject([{ route: "/api/projects/:id/weekly-email", project_id: "not-a-project", member_id: M, result: "refused" }]);
  });

  it("writes nothing for someone not signed in", async () => {
    expect(await get(`/api/projects/${P}/weekly-email`, "")).toBe(401);
    expect(lines()).toEqual([]);
  });
});
