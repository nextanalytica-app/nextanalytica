import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ROLLUP_TABLES, rollupStatements, type ConversionDef } from "../src/rollup.ts";

const schema = readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8");
/** A table's stored columns, from its CREATE in schema.sql, in order. */
const columnsOf = (table: string) => {
  const head = `CREATE TABLE IF NOT EXISTS ${table} ON CLUSTER na (`;
  const chunk = schema.split("\n;\n").find(st => st.includes(head))!;
  const create = chunk.slice(chunk.indexOf(head)); // a chunk can start with comment lines that hold a "("
  const body = create.slice(create.indexOf("(") + 1, create.indexOf(") ENGINE"));
  // split at top-level commas only (AggregateFunction(…, …), Map(…, …))
  const out: string[] = []; let depth = 0, cur = "";
  for (const c of body.replace(/--.*$/gm, "")) {
    if (c === "(") depth++; if (c === ")") depth--;
    if (c === "," && depth === 0) { out.push(cur); cur = ""; } else cur += c;
  }
  out.push(cur);
  return out.map(s => s.trim().split(/\s+/)[0]!).filter(Boolean);
};
const listOf = (st: string) => /^INSERT INTO (\w+) \(([^)]*)\)/.exec(st);
const demo: ConversionDef[] = [{ key: "demo", rule: { form: "demo", step: "submit" } }];

describe("the rollup statements", () => {
  it("each insert names the columns of its table, in the order of schema.sql", () => {
    for (const defs of [[], demo]) {
      for (const st of rollupStatements("p", "2026-12-07", defs).statements.filter(s => s.startsWith("INSERT"))) {
        const m = listOf(st);
        expect(m, st.slice(0, 60)).not.toBeNull();
        expect(m![2]!.split(",").map(s => s.trim())).toEqual(columnsOf(m![1]!));
      }
    }
  });

  it("carries the build it is given", () => {
    expect(rollupStatements("p", "2026-12-07", demo, 42).params.build).toBe(42);
  });

  it("inserts the build, then marks it, then deletes older builds", () => {
    const { statements, cleanup, params } = rollupStatements("p", "2026-12-07", demo, 42);
    expect(params.build).toBe(42);
    expect(statements.map(s => s.split(/\s/).slice(0, 3).join(" "))).toEqual([
      ...Array(9).fill(expect.stringMatching(/^INSERT INTO r_(?!builds)/)),
      "INSERT INTO r_builds", ...Array(8).fill(expect.stringMatching(/^DELETE FROM r_/))]);
    for (const st of statements.filter(s => s.startsWith("DELETE"))) expect(st).toMatch(/AND build < \{build:UInt64\}$/);
    expect(statements.filter(s => s.startsWith("DELETE")).map(s => s.split(" ")[2])).toEqual([...ROLLUP_TABLES]);
    expect(cleanup).toHaveLength(8);
    for (const st of cleanup) expect(st).toMatch(/AND build = \{build:UInt64\}$/);
    expect(rollupStatements("p", "2026-12-07", []).statements.filter(s => s.startsWith("INSERT"))).toHaveLength(8); // 7 inserts and the marker
  });
});
