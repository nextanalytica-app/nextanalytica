import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { IT, STACK } from "../../../vitest.shared";
import { clickhouseColumns, kafkaLog, type ColumnStore, type EventLog } from "../src";

/**
 * The real drivers against the local stack: the same interfaces the fakes pass in the unit tests. Topics and the
 * database are this run's own.
 */
const open: { close?: () => Promise<void> }[] = [];
afterAll(async () => { for (const x of open) await x.close?.(); });

describe("Kafka (EventLog, Redpanda locally)", () => {
  it("what is published comes back to a consumer group, keyed by project", async () => {
    const log: EventLog = await kafkaLog(STACK.kafka); open.push(log);
    const topic = `${IT.name("log")}-${randomUUID().slice(0, 8)}`;
    const { Kafka } = await import("kafkajs");
    const admin = new Kafka({ brokers: STACK.kafka }).admin(); await admin.connect();
    await admin.createTopics({ topics: [{ topic, numPartitions: 1 }], waitForLeaders: true });
    await log.publish(topic, [{ key: "northwind", value: JSON.stringify({ e: "pageview" }) }, { key: "kava", value: JSON.stringify({ e: "click" }) }]);
    const got: { key: string; value: string }[] = [];
    const group = `${topic}-g`;
    const stop = await log.consume(topic, group, async (b) => { got.push(...b); });
    for (let i = 0; i < 100 && got.length < 2; i++) await new Promise((r) => setTimeout(r, 200));
    await stop();
    await admin.deleteTopics({ topics: [topic] }); await admin.deleteGroups([group]).catch(() => undefined); await admin.disconnect();
    expect(got.map((m) => m.key)).toEqual(["northwind", "kava"]);
  });
});

describe("ClickHouse (ColumnStore)", () => {
  it("inserts and reads back one project's rows only, with bound parameters", async () => {
    const { createClient } = await import("@clickhouse/client");
    const db = IT.db("services");
    const admin = createClient({ url: STACK.clickhouse });
    await admin.command({ query: `CREATE DATABASE IF NOT EXISTS ${db}` });
    const ch: ColumnStore = await clickhouseColumns(`${STACK.clickhouse.replace(/\/nextanalytica$/, "")}/${db}`); open.push(ch);
    try {
      await admin.command({ query: `CREATE TABLE ${db}.sample_rows (project_id String, path String, n UInt32) ENGINE = MergeTree ORDER BY (project_id, path)` });
      await ch.insert("sample_rows", [{ project_id: "northwind", path: "/", n: 3 }, { project_id: "kava", path: "/", n: 5 }]);
      const rows = await ch.query<{ path: string; n: number }>(`SELECT path, n FROM sample_rows WHERE project_id = {projectId:String}`, { projectId: "northwind" });
      expect(rows).toEqual([{ path: "/", n: 3 }]);
      await expect(ch.query(`SELECT 1`, {} as never)).rejects.toThrow(/project/);
    } finally { await admin.command({ query: `DROP DATABASE IF EXISTS ${db}` }); await admin.close(); }
  });
});
