/**
 * SIGNUP_EMAILS (self-host design): with the list set, only a listed address, an invited address or a known member may make
 * an account, by email link or by a provider; a refused address gets the answer a listed one gets. Unset, as in our cloud,
 * anyone may sign up. Against the local Postgres as the App API's role.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK, dropDatabase } from "../../../vitest.shared.ts";
import { migrate } from "@nextanalytica/db";
import { Auth, DevMailer, SMOKE_EMAIL, signupEmails, type SignInProvider } from "@nextanalytica/auth";
import { MemoryEdgeKeys } from "@nextanalytica/platform/edge-keys";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApi } from "../src/app.ts";

const run = (process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 16).toLowerCase();
const DB = `it_signup_${run}`;
const url = STACK.postgres.replace(/\/[^/]+$/, `/${DB}`);
let owner: pg.Pool, asApi: pg.Pool, closed: Auth, open: Auth, closedMail: DevMailer, openMail: DevMailer, server: Server, base: string, apiMail: DevMailer;
const OWNER = randomUUID(), P = randomUUID();
const github: SignInProvider = {
  authorize: ({ state }) => `https://github.test/authorize?state=${state}`,
  identify: async ({ code }) => ({ subject: "gh-" + code, email: code, verified: true }),
};
const unverified: SignInProvider = { ...github, identify: async ({ code }) => ({ subject: "ms-" + code, email: code, verified: false }) };
const LISTED = ["owner@shop.io", "l1@shop.io", "l2@shop.io", "l3@shop.io", "l4@shop.io", "l5@shop.io", "l6@shop.io", "p1@shop.io", "p2@shop.io", "p3@shop.io", "http1@shop.io"];
const opts = { linkPath: "/l" };
const tokenOf = (m: DevMailer, to: string) => new URL(m.last.get(to)!.match(/https?:\/\/\S+/)![0]).searchParams.get("t")!;
const count = async (sql: string, email: string) => (await owner.query(sql, [email])).rowCount;
const rows = (email: string) => Promise.all([count("SELECT 1 FROM signin_link WHERE email = $1", email), count("SELECT 1 FROM member WHERE email = $1", email)]);
async function viaProvider(a: Auth, code: string, id: "github" | "microsoft" = "github") {
  const s = (await a.providerStart(id, "/cb"))!;
  return a.providerFinish(id, "/cb", "/l", s.state, code, s.state);
}

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.query(`CREATE DATABASE ${DB}`); await admin.end();
  await migrate(url, "global", { next: true });
  owner = new pg.Pool({ connectionString: url });
  asApi = new pg.Pool({ connectionString: url, options: "-c role=app_api" });
  closedMail = new DevMailer(true); openMail = new DevMailer(true);
  const cfg = { publicUrl: new URL("http://localhost"), providers: { github, microsoft: unverified } };
  closed = new Auth(asApi, { ...cfg, mailer: closedMail, signupEmails: new Set(LISTED) });
  open = new Auth(asApi, { ...cfg, mailer: openMail });
  await owner.query("INSERT INTO member (id, email) VALUES ($1, 'host@shop.io')", [OWNER]);
  apiMail = new DevMailer(true);
  server = createServer(); await new Promise<void>(r => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { app } = createApi({ publicUrl: new URL(base), global: asApi, regions: {}, edge: new MemoryEdgeKeys(), mailer: apiMail, ch: {}, runner: { master: Buffer.alloc(32) }, signupEmails: new Set(LISTED) });
  server.on("request", app);
  await owner.query("INSERT INTO project_registry (project_id, region, domain) VALUES ($1, 'eu', 'shop.io')", [P]);
});
afterAll(async () => {
  server?.close();
  await owner?.end(); await asApi?.end();
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect(); await dropDatabase(admin, DB); await admin.end();
});

const post = (email: string) => fetch(`${base}/api/signin/email`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email }) }).then(async r => ({ status: r.status, body: (await r.text()).replaceAll(email, "X") }));
const invite = (email: string, o: { expires?: string; accepted?: boolean } = {}) =>
  owner.query("INSERT INTO invite (id, project_id, email, role, invited_by, expires_at, accepted_at) VALUES ($1, $2, $3, 'member', $4, now() + $5::interval, $6)", [randomUUID(), P, email, OWNER, o.expires ?? "1 day", o.accepted ? new Date() : null]);

describe("SIGNUP_EMAILS", () => {
  it("a listed address gets a link and an account", async () => {
    expect(await closed.sendLink("owner@shop.io", opts)).toBe(true);
    expect(closedMail.sent.filter(m => m.to === "owner@shop.io")).toHaveLength(1);
    expect((await closed.useLink(tokenOf(closedMail, "owner@shop.io")))?.memberId).toBeTruthy();
  });

  it("the list is compared as normalizeEmail compares: case and spaces don't matter", async () => {
    expect(await closed.sendLink(" L1@Shop.io ", opts)).toBe(true);
    expect(closedMail.sent.filter(m => m.to === " L1@Shop.io ")).toHaveLength(1);
  });

  it("anyone else gets the same answer, no mail, no member and no link that works", async () => {
    expect(await closed.sendLink("stranger1@shop.io", opts)).toBe(true);
    expect(closedMail.sent.some(m => m.to === "stranger1@shop.io")).toBe(false);
    expect(closedMail.last.has("stranger1@shop.io")).toBe(false);
    expect((await count("SELECT 1 FROM member WHERE email = $1", "stranger1@shop.io"))).toBe(0);
    // the row is stored and counted like any other, but nobody was given its token
    expect(await count("SELECT 1 FROM signin_link WHERE email = $1", "stranger1@shop.io")).toBe(1);
  });

  it("a refused address is limited exactly as a listed one: the same answer on every request, 429 on the same one", async () => {
    const answers = async (a: Auth, email: string) => { const out: boolean[] = []; for (let i = 0; i < 7; i++) out.push(await a.sendLink(email, { ...opts, requester: "198.51.100.7" })); return out; };
    const listed = await answers(closed, "l2@shop.io"), refused = await answers(closed, "stranger2@shop.io");
    expect(listed).toEqual([true, true, true, true, true, false, false]);
    expect(refused).toEqual(listed);
  });

  it("a refused address counts toward its requester's limit, as a listed one does", async () => {
    const low = new Auth(asApi, { publicUrl: new URL("http://localhost"), mailer: closedMail, signupEmails: new Set(LISTED), linkLimits: { perRequester: 3 } });
    const r = { ...opts, requester: "198.51.100.8" };
    expect(await low.sendLink("stranger3a@shop.io", r)).toBe(true);
    expect(await low.sendLink("stranger3b@shop.io", r)).toBe(true);
    expect(await low.sendLink("stranger3c@shop.io", r)).toBe(true);
    expect(await low.sendLink("l3@shop.io", r)).toBe(false);
    expect(await low.sendLink("stranger3d@shop.io", r)).toBe(false);
  });

  it("over HTTP, POST /api/signin/email answers a refused address as a listed one, 429 included", async () => {
    const l: { status: number; body: string }[] = [], x: typeof l = [];
    for (let i = 0; i < 7; i++) { l.push(await post("http1@shop.io")); x.push(await post("stranger4@shop.io")); }
    expect(l.map(r => r.status)).toEqual([200, 200, 200, 200, 200, 429, 429]);
    expect(x).toEqual(l);
    expect(apiMail.sent.some(m => m.to === "stranger4@shop.io")).toBe(false);
    expect(apiMail.sent.filter(m => m.to === "http1@shop.io")).toHaveLength(5);
    expect(await count("SELECT 1 FROM member WHERE email = $1", "stranger4@shop.io")).toBe(0);
  });

  it("an invited address and a known member still sign in", async () => {
    await invite("guest@shop.io");
    expect(await closed.sendLink("guest@shop.io", opts)).toBe(true);
    expect(closedMail.sent.some(m => m.to === "guest@shop.io")).toBe(true);
    expect((await closed.useLink(tokenOf(closedMail, "guest@shop.io")))?.memberId).toBeTruthy();
    const old = randomUUID();
    await owner.query("INSERT INTO member (id, email) VALUES ($1, 'old@shop.io')", [old]);
    await owner.query("INSERT INTO member_login (member_id, provider, subject) VALUES ($1, 'email', 'old@shop.io')", [old]);
    expect(await closed.sendLink("old@shop.io", opts)).toBe(true);
    expect(closedMail.sent.some(m => m.to === "old@shop.io")).toBe(true);
  });

  it("an expired invite and an accepted one do not make their address allowed", async () => {
    await invite("expired@shop.io", { expires: "-1 day" });
    await invite("accepted@shop.io", { accepted: true });
    for (const e of ["expired@shop.io", "accepted@shop.io"]) {
      expect(await closed.sendLink(e, opts)).toBe(true);
      expect(closedMail.sent.some(m => m.to === e)).toBe(false);
      expect((await viaProvider(closed, e)).kind).toBe("failed");
      expect(await count("SELECT 1 FROM member WHERE email = $1", e)).toBe(0);
    }
  });

  it("a member with no email login (only a member row) still gets a link", async () => {
    await owner.query("INSERT INTO member (id, email) VALUES ($1, 'row@shop.io')", [randomUUID()]);
    await closed.sendLink("row@shop.io", opts);
    expect(closedMail.sent.some(m => m.to === "row@shop.io")).toBe(true);
  });

  it("a link made before the list was set can't make an account for an address that isn't on it", async () => {
    await open.sendLink("early@shop.io", opts);
    expect(await closed.useLink(tokenOf(openMail, "early@shop.io"))).toBeUndefined();
    expect(await rows("early@shop.io")).toEqual([1, 0]);
  });

  it("provider sign-in follows the same rule", async () => {
    expect(await viaProvider(closed, "dev@else.io")).toEqual({ kind: "failed" });
    expect(await rows("dev@else.io")).toEqual([0, 0]);
    expect((await viaProvider(closed, "p1@shop.io")).kind).toBe("session");
    expect((await viaProvider(closed, "P2@Shop.io")).kind).toBe("session");
  });

  it("an unverified provider address is answered as today (emailed), and a refused one gets no mail", async () => {
    expect(await viaProvider(closed, "unv@else.io", "microsoft")).toEqual({ kind: "emailed" });
    expect(closedMail.sent.some(m => m.to === "unv@else.io")).toBe(false);
    expect(await viaProvider(closed, "p3@shop.io", "microsoft")).toEqual({ kind: "emailed" });
    expect(closedMail.sent.some(m => m.to === "p3@shop.io")).toBe(true);
  });

  it("the smoke member never gets a link, counted like any request, and never signs in by a provider", async () => {
    await closed.memberFor(SMOKE_EMAIL);
    expect(await closed.sendLink(SMOKE_EMAIL, opts)).toBe(true);
    expect(closedMail.sent.some(m => m.to === SMOKE_EMAIL)).toBe(false);
    expect(await open.sendLink(SMOKE_EMAIL, opts)).toBe(true);
    expect(openMail.sent.some(m => m.to === SMOKE_EMAIL)).toBe(false);
    expect(await count("SELECT 1 FROM signin_link WHERE email = $1", SMOKE_EMAIL)).toBe(2); // one per call, counted like any request
    expect((await viaProvider(closed, SMOKE_EMAIL)).kind).toBe("failed");
    expect((await viaProvider(open, SMOKE_EMAIL)).kind).toBe("failed");
  });

  it("without SIGNUP_EMAILS anyone may sign up, as today", async () => {
    expect(await open.sendLink("stranger5@shop.io", opts)).toBe(true);
    expect(openMail.sent.some(m => m.to === "stranger5@shop.io")).toBe(true);
    expect((await open.useLink(tokenOf(openMail, "stranger5@shop.io")))?.memberId).toBeTruthy();
    expect((await viaProvider(open, "dev5@else.io")).kind).toBe("session");
  });

  it("memberFor still makes an account (an invite being accepted, the smoke bootstrap)", async () => {
    expect(await closed.memberFor("x@shop.io")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("reads SIGNUP_EMAILS", () => {
    expect(signupEmails({ SIGNUP_EMAILS: " Owner@Shop.io, ,b@x.io" })).toEqual(new Set(["owner@shop.io", "b@x.io"]));
    expect(signupEmails({})).toBeUndefined();
    expect(signupEmails({ SIGNUP_EMAILS: " , " })).toBeUndefined();
  });
});
