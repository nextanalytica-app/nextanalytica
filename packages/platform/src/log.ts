/**
 * The event log: Kafka in production, an array in memory. Topics carry the project in every message key, so one
 * project's events stay in order on one partition.
 */
export type LogMessage = { key: string; value: string; at: number };

export interface EventLog {
  /** Closes the connection (the drivers; the fakes have nothing to close). */
  close?(): Promise<void>;
  publish(topic: string, messages: { key: string; value: string }[]): Promise<void>;
  /** Reads from an offset (memory) or subscribes (Kafka); the handler's failure leaves the offset where it was. */
  consume(topic: string, group: string, handle: (batch: LogMessage[]) => Promise<void>): Promise<() => Promise<void>>;
}

export const TOPICS = { events: "project.events.v1", changes: "project.changes.v1", runs: "agent.runs.v1" } as const;

export class MemoryLog implements EventLog {
  readonly topics = new Map<string, LogMessage[]>();
  private offsets = new Map<string, number>();
  private waiters = new Map<string, (() => void)[]>();
  async publish(topic: string, messages: { key: string; value: string }[]) {
    const t = this.topics.get(topic) ?? []; for (const m of messages) t.push({ ...m, at: Date.now() }); this.topics.set(topic, t);
    for (const w of this.waiters.get(topic) ?? []) w();
  }
  /** Drains what's there for a group (tests call it directly). */
  async drain(topic: string, group: string, handle: (batch: LogMessage[]) => Promise<void>) {
    const k = `${topic}:${group}`; const from = this.offsets.get(k) ?? 0; const batch = (this.topics.get(topic) ?? []).slice(from);
    if (!batch.length) return 0;
    await handle(batch); this.offsets.set(k, from + batch.length); return batch.length;
  }
  async consume(topic: string, group: string, handle: (batch: LogMessage[]) => Promise<void>) {
    let on = true;
    const run = () => { if (on) void this.drain(topic, group, handle); };
    const ws = this.waiters.get(topic) ?? []; ws.push(run); this.waiters.set(topic, ws); run();
    return async () => { on = false; };
  }
}

/** Kafka (kafkajs). Verified against a real broker at handoff. */
export async function kafkaLog(brokers: string[], clientId = "nextanalytica"): Promise<EventLog> {
  const { Kafka } = await import("kafkajs");
  const kafka = new Kafka({ clientId, brokers });
  const producer = kafka.producer({ idempotent: true }); await producer.connect();
  const consumers: { disconnect: () => Promise<void> }[] = [];
  return {
    publish: async (topic, messages) => { await producer.send({ topic, messages }); },
    consume: async (topic, group, handle) => {
      const c = kafka.consumer({ groupId: group }); await c.connect(); await c.subscribe({ topic, fromBeginning: true });
      consumers.push(c);
      await c.run({ eachBatch: async ({ batch }) => { await handle(batch.messages.map((m) => ({ key: m.key?.toString() ?? "", value: m.value?.toString() ?? "", at: Number(m.timestamp) }))); } });
      return async () => { await c.disconnect(); };
    },
    close: async () => { await Promise.all(consumers.map((c) => c.disconnect())); await producer.disconnect(); },
  };
}
