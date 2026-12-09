/**
 * The daily purge of the OAuth server's leftovers on the global layer, run as the worker's own role (`scheduler`):
 * expired authorization requests and codes, and clients nobody has used for 30 days.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK, dropDatabase } from "../../../vitest.shared.ts";
import { migrate } from "@nextanalytica/db";
import { purgeOAuth, SCHEDULES } from "../src/schedule.ts";

const run = (process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 16).toLowerCase();
const DB = `it_wog_${run}`;
const url = STACK.postgres.replace(/\/[^/]+$/, `/${DB}`);
let owner: pg.Pool, scheduler: pg.Pool;

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.query(`CREATE DATABASE ${DB}`); await admin.end();
  await migrate(url, "global", { next: true });
  owner = new pg.Pool({ connectionString: url });
  scheduler = new pg.Pool({ connectionString: url, options: "-c role=scheduler" });
});
afterAll(async () => {
  await owner?.end(); await scheduler?.end();
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect(); await dropDatabase(admin, DB); await admin.end();
});

describe("expired-oauth-rows-never-purged", () => {
  it("deletes expired requests and codes, and DCR and CIMD clients unused for 30 days; keeps everything still live or in use", async () => {
    const member = randomUUID();
    await owner.query("INSERT INTO member (id, email) VALUES ($1, $2)", [member, `${member}@x.io`]);
    const client = async (id: string, kind: "dcr" | "cimd", ageDays: number) => owner.query(
      "INSERT INTO oauth_client (client_id, kind, metadata, created_at, fetched_at) VALUES ($1, $2, '{}', now() - make_interval(days => $3), $4)",
      [id, kind, ageDays, kind === "cimd" ? new Date(Date.now() - ageDays * 86_400_000) : null]);
    await client("old-dcr", "dcr", 40);                 // never used: goes
    await client("https://old.example/c.json", "cimd", 40); // fetched 40 days ago, never used: goes
    await client("new-dcr", "dcr", 1);                  // registered yesterday: stays
    await client("used-dcr", "dcr", 40);                // has a token: stays
    await client("waiting-dcr", "dcr", 40);             // a live request right now: stays
    const request = (client_id: string, expiresInMin: number) => owner.query(
      "INSERT INTO oauth_request (id, client_id, params, expires_at) VALUES ($1, $2, '{}', now() + make_interval(mins => $3)) RETURNING id",
      [randomUUID(), client_id, expiresInMin]);
    await request("new-dcr", -1);                       // expired: goes
    await request("waiting-dcr", 10);                   // live: stays
    await owner.query("INSERT INTO signin_link (token_hash, email, request_id, expires_at) SELECT 'h', 'a@x.io', id, now() FROM oauth_request WHERE client_id = 'new-dcr'");
    const code = (hash: string, expiresInMin: number) => owner.query(
      "INSERT INTO oauth_code (code_hash, client_id, member_id, redirect_uri, code_challenge, expires_at) VALUES ($1, 'new-dcr', $2, 'https://x/cb', 'c', now() + make_interval(mins => $3))",
      [hash, member, expiresInMin]);
    await code("expired", -1);
    await code("live", 5);
    await owner.query("INSERT INTO oauth_token (id, family, kind, token_hash, client_id, member_id, expires_at) VALUES ($1, $2, 'refresh', 't', 'used-dcr', $3, now() + interval '60 days')", [randomUUID(), randomUUID(), member]);

    expect(await purgeOAuth(scheduler)).toEqual({ requests: 1, codes: 1, clients: 2 });
    expect((await owner.query("SELECT client_id FROM oauth_client ORDER BY client_id")).rows.map(r => r.client_id)).toEqual(["new-dcr", "used-dcr", "waiting-dcr"]);
    expect((await owner.query("SELECT client_id FROM oauth_request")).rows).toEqual([{ client_id: "waiting-dcr" }]);
    expect((await owner.query("SELECT code_hash FROM oauth_code")).rows).toEqual([{ code_hash: "live" }]);
    expect((await owner.query("SELECT 1 FROM signin_link")).rowCount).toBe(0); // went with its request
    expect(await purgeOAuth(scheduler)).toEqual({ requests: 0, codes: 0, clients: 0 });
  });

  it("runs daily", () => {
    expect(SCHEDULES.find(s => s.kind === "purge_oauth")).toMatchObject({ everyMs: 86_400_000 });
  });
});
