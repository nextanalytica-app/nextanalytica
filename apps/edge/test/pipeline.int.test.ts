import { execFileSync } from "node:child_process";
import { createConnection } from "node:net";
import { createClient } from "@clickhouse/client";
import { checkEvent } from "@nextanalytica/data";
import { createTracker } from "@nextanalytica/tracker";
import { describe, expect, it } from "vitest";
import { IT, STACK } from "../../../vitest.shared";
import { collect, kafkaRest } from "../src/collect";
import { serverEvents } from "../src/server";

/**
 * The whole event path on the local stack: the tracker's batch → the edge collector → Kafka through its REST proxy →
 * the Go ingest service → ClickHouse (v1 schema). ClickHouse is infra/compose.yaml's (18123, user `na`) unless
 * CLICKHOUSE_TEST_URL says otherwise; Kafka and its REST proxy are STACK's, and the test is skipped where none runs.
 */
const CH = (process.env.CLICKHOUSE_TEST_URL ?? "http://na:dev-only@127.0.0.1:18123").replace(/\/$/, "");
async function ch(sql: string, db = ""): Promise<Record<string, unknown>[]> {
  const u = new URL(CH);
  const post = () => fetch(`${u.origin}/?${new URLSearchParams({ ...(db ? { database: db } : {}), default_format: "JSONEachRow" })}`, {
    method: "POST", body: sql, headers: { "X-ClickHouse-User": decodeURIComponent(u.username), "X-ClickHouse-Key": decodeURIComponent(u.password) },
  });
  // The Go run below blocks this process for about as long as ClickHouse keeps an idle connection, so the next query can go out on the
  // connection ClickHouse is just closing ("other side closed"). That query never ran: send it once more, afresh.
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

describe.skipIf(!kafkaUp)("tracker to ClickHouse", () => {
  it("a consented visit from an AI assistant becomes v1 rows, a person, and its project's day", async () => {
    const project = IT.name("pipe-site");
    const topic = IT.name("pipe");
    const db = IT.db("pipe");
    await ch(`CREATE DATABASE ${db}`);
    const { Kafka } = await import("kafkajs");
    const admin = new Kafka({ brokers: STACK.kafka }).admin();
    await admin.connect();
    await admin.createTopics({ topics: [{ topic, numPartitions: 1 }], waitForLeaders: true });
    try {
      // A browser: a page view from Perplexity before consent, then a yes, an outbound click, sign-in, and leaving.
      const sent: string[] = [];
      let consent: boolean | null = null;
      const mem = () => { const m = new Map<string, string>(); return { get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => void m.set(k, v), del: (k: string) => void m.delete(k) }; };
      const t = createTracker("msc_itsite_0001", { now: () => Date.now(), random: () => Math.random().toString(36).slice(2), consent: () => consent, send: (b) => sent.push(b), store: mem(), persist: mem() }, { cookieless: true });
      t.pageview("/pricing", "https://www.perplexity.ai/search", undefined, "desktop", { host: "itsite.example", title: "Pricing" });
      t.flush();
      consent = true;
      t.click("/pricing", "outbound", { host: "github.com" });
      t.identify("/pricing", "customer-1", { plan: "team" });
      t.leave("/pricing", 30_000, 80);
      t.flush();

      for (const body of sent) {
        const r = await collect(new Request("https://t.nextanalytica.app/e", { method: "POST", body, headers: { origin: "https://itsite.example" } }), {
          lookup: async () => ({ projectId: project, domain: "itsite.example", tz: "Pacific/Kiritimati", retention_days: 90 }), sink: kafkaRest(STACK.kafkaRest, topic), place: { country: "UA" },
        });
        expect(r.status).toBe(204);
      }

      // The Go service, once.
      execFileSync("go", ["run", "."], {
        cwd: new URL("../../../services/ingest/", import.meta.url).pathname,
        env: { ...process.env, KAFKA_BROKERS: STACK.kafka.join(","), KAFKA_TOPIC: topic, KAFKA_GROUP: `${topic}-g`, KAFKA_DLQ: `${topic}-dlq`, CLICKHOUSE_URL: `${CH}/${db}`, INGEST_ONCE: "1" },
        stdio: "pipe", timeout: 120_000,
      });

      const rows = await ch(`SELECT type, consented, distinct_id, toString(person_id) AS person, channel, ai_source, toString(day) AS day, toString(toDate(ts, 'Pacific/Kiritimati')) AS local, retention_days FROM events WHERE project_id = '${project}' ORDER BY ts`, db);
      expect(rows.map((r) => r.type)).toEqual(["pageview", "click", "identify", "leave"]);
      for (const r of rows) expect(r).toMatchObject({ channel: "AI assistants", ai_source: "perplexity", retention_days: 90 });
      // The project's own day, in its time zone (UTC+14 here, so it differs from UTC's for ten hours a day).
      for (const r of rows) expect(r.day).toBe(r.local);
      expect(rows[0]).toMatchObject({ consented: 0, distinct_id: "", person: "00000000-0000-0000-0000-000000000000" });
      expect(rows[3]).toMatchObject({ consented: 1, distinct_id: "customer-1" });
      expect(rows[1]!.person).toBe(rows[3]!.person);
      const people = await ch(`SELECT is_identified, properties FROM persons FINAL WHERE project_id = '${project}'`, db);
      expect(people).toEqual([{ is_identified: 1, properties: '{"plan":"team"}' }]);
      const ids = await ch(`SELECT count() AS n FROM person_distinct_id FINAL WHERE project_id = '${project}'`, db);
      expect(Number(ids[0]!.n)).toBe(2); // na_id and the user id
    } finally {
      await admin.deleteTopics({ topics: [topic, `${topic}-dlq`] }).catch(() => undefined); // the ingest makes the DLQ; both go
      await admin.deleteGroups([`${topic}-g`]).catch(() => undefined);
      await admin.disconnect();
      await ch(`DROP DATABASE IF EXISTS ${db}`);
    }
  });

  it("one test's signup_completed: the tab's session, the server's user id, a retry, someone else's tab", async () => {
    const project = IT.name("check-site");
    const topic = IT.name("check");
    const db = IT.db("check");
    await ch(`CREATE DATABASE ${db}`);
    const { Kafka } = await import("kafkajs");
    const admin = new Kafka({ brokers: STACK.kafka }).admin();
    await admin.connect();
    await admin.createTopics({ topics: [{ topic, numPartitions: 1 }], waitForLeaders: true });
    const u = new URL(CH);
    const client = createClient({ url: u.origin, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database: db });
    try {
      const since = new Date(Date.now() - 60_000);
      const mem = () => { const m = new Map<string, string>(); return { get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => void m.set(k, v), del: (k: string) => void m.delete(k) }; };
      // A tab: its own tab store (the tracker keeps its session there as na_sid) and its own batches.
      const tab = (props?: Record<string, string>) => {
        const sent: string[] = [], store = mem();
        const t = createTracker("msc_itsite_0002", { now: () => Date.now(), random: () => Math.random().toString(36).slice(2), consent: () => true, send: (b) => sent.push(b), store, persist: mem() }, { cookieless: true });
        t.pageview("/signup", "", undefined, "desktop", { host: "itsite.example", title: "Sign up" });
        t.track("/signup", "signup_completed", props);
        t.flush();
        return { sent, sid: store.get("na_sid")! };
      };
      const a = tab({ plan: "free" }), b = tab();
      expect(a.sid).toBeTruthy();
      expect(b.sid).toBeTruthy();
      expect(b.sid).not.toBe(a.sid);

      const entry = { projectId: project, domain: "itsite.example", tz: "UTC", retention_days: 90 };
      const sink = kafkaRest(STACK.kafkaRest, topic);
      const page = async (body: string) => {
        const r = await collect(new Request("https://t.nextanalytica.app/e", { method: "POST", body, headers: { origin: "https://itsite.example" } }), { lookup: async () => entry, sink, place: { country: "UA" } });
        expect(r.status).toBe(204);
      };
      for (const body of a.sent) await page(body);
      for (const body of a.sent) await page(body); // the retry: the same batch, collected again
      for (const body of b.sent) await page(body);
      const key = `nask_${"t".repeat(24)}`;
      const srv = await serverEvents(new Request("https://t.nextanalytica.app/s", {
        method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({ events: [{ type: "custom", name: "signup_completed", user_id: "u_test", props: { plan: "free" } }] }),
      }), { keyFor: async () => project, lookup: async () => ({ ...entry, live: true }), sink });
      expect(srv.status).toBe(202);

      execFileSync("go", ["run", "."], {
        cwd: new URL("../../../services/ingest/", import.meta.url).pathname,
        env: { ...process.env, KAFKA_BROKERS: STACK.kafka.join(","), KAFKA_TOPIC: topic, KAFKA_GROUP: `${topic}-g`, KAFKA_DLQ: `${topic}-dlq`, CLICKHOUSE_URL: `${CH}/${db}`, INGEST_ONCE: "1" },
        stdio: "pipe", timeout: 120_000,
      });

      const ctx = { projectId: project, today: new Date().toISOString().slice(0, 10), keepDays: 90, conversions: [], currency: "EUR" };
      const read = (input: { session?: string; id?: string; props?: string[]; since?: Date }) =>
        checkEvent(client, ctx, { event: "signup_completed", since: (input.since ?? since).toISOString(), session: input.session, id: input.id, props: input.props });

      // Tab A's session: its one row has the property; tab B's row and the server's are listed, not yours; the retry is dropped.
      const mine = await read({ session: a.sid, props: ["plan"] });
      expect(mine.verdict).toMatchObject({ is: "one", from: "browser" });
      expect(mine.rows).toHaveLength(3);
      const yours = mine.rows.filter((r) => r.yours);
      expect(yours).toHaveLength(1);
      expect(yours[0]!.page_data).toEqual({ plan: "free" });
      const others = mine.rows.filter((r) => !r.yours);
      expect(others.map((r) => r.from).sort()).toEqual(["browser", "server"]);
      expect(mine.more).toBe(0);

      // Nothing to tell the senders apart: three of them.
      expect((await read({})).verdict).toMatchObject({ is: "ambiguous", sessions: 3 });
      // The user id the server sent.
      expect((await read({ id: "u_test" })).verdict).toMatchObject({ is: "one", from: "server" });
      // Tab B sent it without plan.
      expect((await read({ session: b.sid, props: ["plan"] })).verdict).toMatchObject({ is: "missing_property", missing: ["plan"] });
      // After every event: none.
      expect((await read({ since: new Date() })).verdict).toMatchObject({ is: "none" });
    } finally {
      await client.close();
      await admin.deleteTopics({ topics: [topic, `${topic}-dlq`] }).catch(() => undefined);
      await admin.deleteGroups([`${topic}-g`]).catch(() => undefined);
      await admin.disconnect();
      await ch(`DROP DATABASE IF EXISTS ${db}`);
    }
  });
});
