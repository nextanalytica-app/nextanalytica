import { execFileSync } from "node:child_process";
import { createConnection } from "node:net";
import { describe, expect, it } from "vitest";
import { IT, STACK } from "../../../vitest.shared";
import { kafkaRest } from "../src/collect";
import { cdpEvents } from "../src/cdp";
import { sha256hex } from "../src/server";

/**
 * A CDP's calls on the local stack: Segment's identify, track, page, group and alias → the edge's `POST /cdp` → Kafka
 * through its REST proxy → the Go ingest → ClickHouse. The alias merges two identified people into one. ClickHouse is
 * infra/compose.yaml's unless CLICKHOUSE_TEST_URL says otherwise; skipped where no Kafka runs.
 */
const CH = (process.env.CLICKHOUSE_TEST_URL ?? "http://na:dev-only@127.0.0.1:18123").replace(/\/$/, "");
async function ch(sql: string, db = ""): Promise<Record<string, unknown>[]> {
  const u = new URL(CH);
  const post = () => fetch(`${u.origin}/?${new URLSearchParams({ ...(db ? { database: db } : {}), default_format: "JSONEachRow" })}`, {
    method: "POST", body: sql, headers: { "X-ClickHouse-User": decodeURIComponent(u.username), "X-ClickHouse-Key": decodeURIComponent(u.password) },
  });
  // As in pipeline.int.test.ts: the Go run blocks this process about as long as ClickHouse keeps an idle connection, so
  // the next query can go out on the connection it is just closing. That query never ran: send it once more, afresh.
  const r = await post().catch((e: unknown) => {
    if ((e as { cause?: { code?: string } }).cause?.code === "UND_ERR_SOCKET") return post();
    throw e;
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${sql}: ${text}`);
  return text.trim() ? text.trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>) : [];
}
const open = (hostPort: string) => new Promise<boolean>((ok) => {
  const [host, port] = hostPort.replace(/^https?:\/\//, "").split(":");
  const s = createConnection({ host, port: Number(port) }, () => { s.end(); ok(true); });
  s.on("error", () => ok(false));
  s.setTimeout(1000, () => { s.destroy(); ok(false); });
});
const kafkaUp = (await open(STACK.kafka[0]!)) && (await open(STACK.kafkaRest));

// a made-up key of the right shape, never a real one
const KEY = "nask_" + "t".repeat(32);

describe.skipIf(!kafkaUp)("CDP to ClickHouse", () => {
  it("Segment's calls become rows of no visit, people linked by their ids, and an alias merges two people", async () => {
    const project = IT.name("cdp-site");
    const topic = IT.name("cdp");
    const db = IT.db("cdp");
    await ch(`CREATE DATABASE ${db}`);
    const { Kafka } = await import("kafkajs");
    const admin = new Kafka({ brokers: STACK.kafka }).admin();
    await admin.connect();
    await admin.createTopics({ topics: [{ topic, numPartitions: 1 }], waitForLeaders: true });
    try {
      const hash = await sha256hex(KEY);
      const d: Parameters<typeof cdpEvents>[1] = {
        keyFor: async (h) => (h === hash ? "msc_cdpsite_0001" : null),
        lookup: async () => ({ projectId: project, domain: "northwind.example", tz: "Europe/Kyiv", retention_days: 90 }),
        sink: kafkaRest(STACK.kafkaRest, topic),
      };
      const t = (s: number) => new Date(Date.now() - 600_000 + s * 1000).toISOString();
      const send = async (body: unknown) => {
        const r = await cdpEvents(new Request("https://t.nextanalytica.app/cdp", { method: "POST", headers: { authorization: `Bearer ${KEY}` }, body: JSON.stringify(body) }), d);
        expect(r.status).toBe(200);
        return r;
      };
      // A visitor browses anonymously, signs up as u_42 and joins a company; an older account of theirs, old-9, was
      // identified before; then the site aliases old-9 to u_42.
      expect(await send({ batch: [
        { type: "page", anonymousId: "ajs-anon-1", messageId: "m1", timestamp: t(1), properties: { url: "https://northwind.example/pricing?ref=mail", title: "Pricing" } },
        { type: "track", anonymousId: "ajs-anon-1", messageId: "m2", timestamp: t(2), event: "Trial Started", properties: { plan: "team" } },
        { type: "identify", userId: "u_42", anonymousId: "ajs-anon-1", messageId: "m3", timestamp: t(3), traits: { plan: "team" } },
        { type: "group", userId: "u_42", groupId: "acme", messageId: "m4", timestamp: t(4), traits: { name: "Acme" } },
        { type: "track", userId: "u_42", messageId: "m5", timestamp: t(5), event: "Order Completed", properties: { order_id: "A-1001", revenue: 49, currency: "EUR" } },
        { type: "identify", userId: "old-9", messageId: "m6", timestamp: t(6), traits: { company: "Acme" } },
        { type: "screen", userId: "u_42", messageId: "m7", timestamp: t(7), name: "Home" },
      ] })).toEqual({ status: 200, rows: 6, skipped: 1 });
      await send({ type: "alias", previousId: "old-9", userId: "u_42", messageId: "m8", timestamp: t(8) });

      execFileSync("go", ["run", "."], {
        cwd: new URL("../../../services/ingest/", import.meta.url).pathname,
        env: { ...process.env, KAFKA_BROKERS: STACK.kafka.join(","), KAFKA_TOPIC: topic, KAFKA_GROUP: `${topic}-g`, KAFKA_DLQ: `${topic}-dlq`, CLICKHOUSE_URL: `${CH}/${db}`, INGEST_ONCE: "1" },
        stdio: "pipe", timeout: 120_000,
      });

      const rows = await ch(`SELECT type, path, is_bot, bot_name, channel, tracker_version, distinct_id, toString(person_id) AS person, order_ref FROM events WHERE project_id = '${project}' ORDER BY ts`, db);
      expect(rows.map((r) => r.type)).toEqual(["pageview", "custom", "identify", "group", "order", "identify", "identify"]);
      for (const r of rows) expect(r).toMatchObject({ is_bot: 1, bot_name: "Server", channel: "Server", tracker_version: "cdp" });
      expect(rows[0]).toMatchObject({ path: "/pricing", distinct_id: "ajs-anon-1" });
      expect(rows[4]).toMatchObject({ order_ref: "A-1001" });
      // Reads join events through person_distinct_id: every id, the anonymous one and the aliased account included, is one person.
      const ids = await ch(`SELECT distinct_id, toString(person_id) AS person FROM person_distinct_id FINAL WHERE project_id = '${project}' AND is_deleted = 0 ORDER BY distinct_id`, db);
      expect(ids.map((r) => r.distinct_id)).toEqual(["ajs-anon-1", "old-9", "u_42"]);
      expect(new Set(ids.map((r) => r.person)).size).toBe(1);
      const people = await ch(`SELECT is_identified, properties FROM persons FINAL WHERE project_id = '${project}' AND is_deleted = 0`, db);
      expect(people).toHaveLength(1);
      expect(JSON.parse(people[0]!.properties as string)).toEqual({ plan: "team", company: "Acme" });
      const groups = await ch(`SELECT group_type, group_key FROM groups FINAL WHERE project_id = '${project}'`, db);
      expect(groups).toEqual([{ group_type: "company", group_key: "acme" }]);
      // No visit was made: every row is from the Server sender, so none counts as a visit or a visitor.
      const visits = await ch(`SELECT count() AS n FROM events WHERE project_id = '${project}' AND is_bot = 0`, db);
      expect(Number(visits[0]!.n)).toBe(0);
    } finally {
      await admin.deleteTopics({ topics: [topic, `${topic}-dlq`] }).catch(() => undefined);
      await admin.deleteGroups([`${topic}-g`]).catch(() => undefined);
      await admin.disconnect();
      await ch(`DROP DATABASE IF EXISTS ${db}`);
    }
  });
});
