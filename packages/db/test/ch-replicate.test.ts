import { describe, expect, it } from "vitest";
import { replicatedDDL } from "../src/ch-replicate.ts";

/** `SHOW CREATE TABLE` as ClickHouse 25.8 prints the old, non-replicated shape (shortened to the parts that matter). */
const persons = `CREATE TABLE nextanalytica.persons
(
    \`project_id\` LowCardinality(String),
    \`person_id\` UUID,
    \`version\` UInt64,
    \`is_deleted\` UInt8,
    \`retention_days\` UInt16 DEFAULT 400
)
ENGINE = ReplacingMergeTree(version, is_deleted)
ORDER BY (project_id, person_id)
SETTINGS index_granularity = 8192`;

const events = `CREATE TABLE nextanalytica.events
(
    \`project_id\` LowCardinality(String),
    \`day\` Date,
    \`retention_days\` UInt16 DEFAULT 400,
    INDEX ix_distinct distinct_id TYPE bloom_filter(0.01) GRANULARITY 1
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, day)
TTL day + toIntervalDay(retention_days)
SETTINGS non_replicated_deduplication_window = 1000, index_granularity = 8192`;

describe("replicatedDDL", () => {
  it("renames the table, makes it ON CLUSTER na and replicated, keeping the engine's arguments", () => {
    const ddl = replicatedDDL(persons, "persons_repl");
    expect(ddl).toContain("CREATE TABLE nextanalytica.persons_repl ON CLUSTER na\n(");
    expect(ddl).toContain("ENGINE = ReplicatedReplacingMergeTree(version, is_deleted)\n");
    expect(ddl).toContain("ORDER BY (project_id, person_id)");
  });

  it("a table with no dedup window before gets none after: an identical block inserted again still lands", () => {
    expect(replicatedDDL(persons, "persons_repl")).toContain("SETTINGS replicated_deduplication_window = 0, index_granularity = 8192");
    expect(replicatedDDL(persons.replace("\nSETTINGS index_granularity = 8192", ""), "p")).toMatch(/\nSETTINGS replicated_deduplication_window = 0$/);
  });

  it("turns the non-replicated dedup window into the replicated one and keeps the rest", () => {
    const ddl = replicatedDDL(events, "events_repl");
    expect(ddl).toContain("ENGINE = ReplicatedMergeTree\n");
    expect(ddl).toContain("SETTINGS replicated_deduplication_window = 1000, index_granularity = 8192");
    expect(ddl).not.toContain("non_replicated");
    expect(ddl).toContain("TTL day + toIntervalDay(retention_days)");
    expect(ddl).toContain("INDEX ix_distinct distinct_id");
  });

  it("refuses an engine that isn't one of ours", () => {
    expect(() => replicatedDDL("CREATE TABLE nextanalytica.x\n(\n    `a` UInt8\n)\nENGINE = Memory", "x_repl")).toThrow(/not a MergeTree/);
    expect(() => replicatedDDL(persons.replace("ReplacingMergeTree", "ReplicatedReplacingMergeTree"), "p")).toThrow(/not a MergeTree/);
  });
});
