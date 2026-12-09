import { execFileSync } from "node:child_process";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK, dropDatabase } from "../../../vitest.shared.ts";
import { READER_HEADER, READER_UNSCOPED } from "../src/clickhouse-access.ts";

/**
 * The reader's lock (DATA-ARCHITECTURE §12 Isolation): after the migrate job, a reader (`na_report`, the dev password
 * locally) sees only the project its request names in the X-NA-Project header, and nothing the query's own text says can
 * change that; every table it can read at all is under the row policy or named, with its reason, in READER_UNSCOPED.
 */
const run = `it_chr_${(process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 20)}`.toLowerCase();
const chUrl = new URL(STACK.clickhouse);
const basic = (user: string, pw: string) => `Basic ${btoa(`${user}:${pw}`)}`;
const send = async (query: string, o: { user?: [string, string]; headers?: Record<string, string>; params?: Record<string, string> } = {}) => {
  const q = new URL(chUrl.origin); q.searchParams.set("database", run);
  for (const [k, v] of Object.entries(o.params ?? {})) q.searchParams.set(k, v);
  const res = await fetch(q, { method: "POST", body: query, headers: { Authorization: basic(...(o.user ?? [chUrl.username, chUrl.password] as [string, string])), ...o.headers } });
  return { ok: res.ok, text: (await res.text()).trim() };
};
const owner = async (query: string) => { const r = await send(query); if (!r.ok) throw new Error(r.text.slice(0, 300)); return r.text; };
const READER: [string, string] = ["na_report", "dev-only"];
const asReader = (query: string, project?: string, params?: Record<string, string>) =>
  send(query, { user: READER, headers: project ? { [READER_HEADER]: project } : {}, params });

const pgAdmin = STACK.postgres, pgUrl = (db: string) => pgAdmin.replace(/\/[^/]+$/, `/${db}`);
const pgGlobal = `${run}_g`, pgEu = `${run}_eu`;
const A = "00000000-0000-7000-8000-0000000000a1", B = "00000000-0000-7000-8000-0000000000b2";

beforeAll(() => {
  execFileSync("pnpm", ["exec", "tsx", "scripts/migrate.ts"], {
    cwd: new URL("..", import.meta.url), encoding: "utf8", stdio: "pipe",
    env: { ...process.env, REGIONS: "eu", MIGRATE_PG_GLOBAL_URL: pgUrl(pgGlobal), MIGRATE_PG_EU_URL: pgUrl(pgEu), MIGRATE_CLICKHOUSE_EU_URL: `${chUrl.origin.replace("//", `//${chUrl.username}:${chUrl.password}@`)}/${run}` },
  });
}, 120_000);
afterAll(async () => {
  await owner(`DROP DATABASE IF EXISTS ${run}`);
  const c = new pg.Client({ connectionString: pgAdmin }); await c.connect();
  for (const db of [pgGlobal, pgEu]) await dropDatabase(c, db);
  await c.end();
});

describe("the reader's project scope", () => {
  beforeAll(async () => {
    for (const [p, n] of [[A, 2], [B, 3]] as const) for (let i = 0; i < n; i++)
      await owner(`INSERT INTO events (project_id, event_id, ts, received_at, day, type, session_id) VALUES ('${p}', generateUUIDv4(), now64(), now64(), today(), 'pageview', ${i + 1})`);
  });
  const count = "SELECT count() FROM events";

  it("shows the reader only the project its request names", async () => {
    expect(await asReader(count, A)).toEqual({ ok: true, text: "2" });
    expect(await asReader(count, B)).toEqual({ ok: true, text: "3" });
    expect(await asReader(`${count} WHERE project_id = '${B}'`, A)).toEqual({ ok: true, text: "0" });
  });

  it("shows nothing to a request that names no project", async () => {
    expect(await asReader(count)).toEqual({ ok: true, text: "0" });
  });

  it("the reader sees only its own project's MCP calls, with no filter of its own", async () => {
    for (const [p, id] of [[A, "00000000-0000-7000-8000-00000000a001"], [B, "00000000-0000-7000-8000-00000000b001"]])
      await owner(`INSERT INTO mcp_tool_calls (project_id, day, event_id, ts, received_at, server, tool, ok, duration_ms, client_source, session_source) VALUES ('${p}', today(), '${id}', now64(), now64(), 's', 't', 1, 1, 'none', 'idle')`);
    expect(await asReader("SELECT toString(event_id) FROM mcp_tool_calls", A)).toEqual({ ok: true, text: "00000000-0000-7000-8000-00000000a001" });
    expect(await asReader(`SELECT count() FROM mcp_tool_calls WHERE project_id = '${B}'`, A)).toEqual({ ok: true, text: "0" });
    expect(await asReader("SELECT count() FROM mcp_tool_calls")).toEqual({ ok: true, text: "0" });
  });

  it("can't be changed by the query's own SETTINGS clause, or by the old setting sent with the request", async () => {
    expect((await asReader(`${count} SETTINGS SQL_na_project = '${B}'`, A)).text).toBe("2");
    expect((await asReader(`${count} SETTINGS SQL_na_project = '${B}'`)).text).toBe("0");
    expect((await asReader(count, A, { SQL_na_project: B })).text).toBe("2");
    expect((await asReader(`SELECT count() FROM (SELECT * FROM events SETTINGS SQL_na_project = '${B}')`, A)).text).toBe("2");
  });

  it("can't be switched off by the query: the setting the policy needs is fixed for the reader", async () => {
    const r = await asReader(`${count} SETTINGS allow_get_client_http_header = 0`, A);
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/should not be changed|SETTING_CONSTRAINT_VIOLATION/);
  });
});

describe("what the reader can read at all", () => {
  it("every table it can read is under the row policy or named in READER_UNSCOPED", async () => {
    const tables = (await owner(`SELECT name FROM system.tables WHERE database = '${run}' ORDER BY name FORMAT TSV`)).split("\n");
    const scoped = new Set((await owner(`SELECT table FROM system.row_policies WHERE database = '${run}' AND short_name = 'na_scoped' AND select_filter LIKE '%getClientHTTPHeader(\\'${READER_HEADER}\\')%' FORMAT TSV`)).split("\n"));
    expect(tables.length).toBeGreaterThan(20);
    const open: string[] = [];
    for (const t of tables) {
      const r = await asReader(`SELECT * FROM \`${t}\` LIMIT 0`, A);
      if (!r.ok) { expect(r.text, t).toMatch(/ACCESS_DENIED/); continue; }
      if (!scoped.has(t) && !(t in READER_UNSCOPED)) open.push(t);
    }
    expect(open).toEqual([]);
  });

  it("can't read a project's visits through the view that fills them", async () => {
    expect((await asReader("SELECT count() FROM sessions_mv", A)).text).toMatch(/ACCESS_DENIED/);
  });
});

describe("the readers' concurrency", () => {
  // check_release sends 6 queries at once (packages/data/src/releases.ts), and every customer's agents share na_agent
  it("6 queries at once from one reader all answer", async () => {
    const answers = await Promise.all(Array.from({ length: 6 }, () => asReader("SELECT sleep(0.5)", A)));
    expect(answers.filter(a => !a.ok).map(a => a.text.slice(0, 120))).toEqual([]);
  });
});
