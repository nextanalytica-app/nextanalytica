/**
 * The ingest writes as na_ingest in production: every table it inserts into needs that user's INSERT grant, or the
 * pipeline stops at the first person it learns (found live, 2026-11-17). Read from the Go source, so a new table there
 * without a grant here fails this test, not production.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { READER_DEV_USER, usersFromEnv, WRITER_DEV_USERS, WRITERS } from "../src/clickhouse-access.ts";

const dir = join(import.meta.dirname, "../../../services/ingest");
const go = readdirSync(dir).filter(f => f.endsWith(".go") && !f.endsWith("_test.go")).map(f => readFileSync(join(dir, f), "utf8")).join("\n");

describe("the ingest's ClickHouse grants", () => {
  it("cover every table the ingest inserts into", () => {
    const direct = [...go.matchAll(/INSERT INTO (\w+) FORMAT/g)].map(m => m[1]);
    const people = [...(go.match(/\}\{\{"\w+", \w+\}(, \{"\w+", \w+\})*\}/)?.[0] ?? "").matchAll(/\{"(\w+)", \w+\}/g)].map(m => m[1]);
    const tables = [...new Set([...direct, ...people])];
    expect(people).toEqual(expect.arrayContaining(["persons", "person_distinct_id"]));
    const grants = WRITERS.na_ingest("nextanalytica");
    for (const t of tables) expect(grants, t).toContain(`GRANT INSERT ON \`nextanalytica\`.${t} TO na_ingest`);
  });
});

/** Each kind of work with its own limits (docs/ARCHITECTURE.md, "ClickHouse users"): a read can fail, never the writes. */
describe("the ClickHouse users' limits", () => {
  const MiB = 1024 ** 2;
  const perUser = (statements: string[], user: string) =>
    Number(statements.find(s => s.startsWith(`ALTER USER ${user} SETTINGS`))?.match(/max_memory_usage_for_user = (\d+)/)?.[1]);

  it("the readers together use at most 1.25 GiB, leaving 0.75 GiB of the 2 GiB cap for writes, jobs and Keeper", () => {
    const st = usersFromEnv({ CH_PASSWORD_NA_AGENT: "a", CH_PASSWORD_NA_REPORT: "b" });
    expect(perUser(st, "na_agent") + perUser(st, "na_report")).toBeLessThanOrEqual(1.25 * 1024 * MiB);
  });

  it("every reader has a concurrency limit", () => {
    for (const st of [usersFromEnv({ CH_PASSWORD_NA_AGENT: "a", CH_PASSWORD_NA_REPORT: "b" }), READER_DEV_USER])
      for (const u of ["na_agent", "na_report"]) expect(st.find(s => s.startsWith(`ALTER USER ${u} SETTINGS`))).toContain("max_concurrent_queries_for_user = 20");
  });

  it("the writers have memory limits, in production and locally", () => {
    const want = { na_ingest: 256 * MiB, na_worker: 512 * MiB, na_mcp: 256 * MiB };
    for (const [u, bytes] of Object.entries(want)) {
      expect(perUser(usersFromEnv({ [`CH_PASSWORD_${u.toUpperCase()}`]: "p" }), u)).toBe(bytes);
      expect(perUser(WRITER_DEV_USERS, u)).toBe(bytes);
    }
    expect(usersFromEnv({ CH_PASSWORD_NA_WORKER: "p" }).find(s => s.startsWith("ALTER USER na_worker SETTINGS"))).not.toContain("max_concurrent_queries");
  });
});
