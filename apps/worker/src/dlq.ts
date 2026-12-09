/**
 * The dead-letter topic (`events-dlq`): the ingest puts there each event ClickHouse refused or it couldn't read
 * (services/ingest), one Kafka message per event, as the edge sent it. The watchdog counts what arrived in the last day
 * (watchdog.ts, alert `dlq`) from the partitions' offsets alone, never reading an event. `infra/redpanda/dlq.sh` shows
 * them and sends them to `events` again once the cause is fixed (docs/RUNBOOK.md "Events in the dead-letter topic").
 */
import type { Sample } from "./watchdog.ts";

/** The two calls of kafkajs's admin client used here (tests pass a fake). */
export interface OffsetsAdmin {
  fetchTopicOffsets(topic: string): Promise<{ partition: number; offset: string; high: string; low: string }[]>;
  fetchTopicOffsetsByTimestamp(topic: string, timestamp?: number): Promise<{ partition: number; offset: string }[]>;
}

/** What arrived in the last day, and all it holds (the topic keeps 7 days, infra/redpanda/init.sh). */
export async function dlqSamples(admin: OffsetsAdmin, topic: string, now = Date.now()): Promise<Sample[]> {
  const ends = await admin.fetchTopicOffsets(topic);
  // per partition, the first offset at or after a day ago; a partition with nothing that new answers -1, its end
  const since = new Map((await admin.fetchTopicOffsetsByTimestamp(topic, now - 86_400_000)).map(p => [p.partition, Number(p.offset)]));
  const labels = { topic };
  return [
    { name: "na_dlq_messages_24h", labels, value: ends.reduce((n, p) => { const s = since.get(p.partition) ?? -1; return n + (s < 0 ? 0 : Number(p.high) - s); }, 0) },
    { name: "na_dlq_messages", labels, value: ends.reduce((n, p) => n + Number(p.high) - Number(p.low), 0) },
  ];
}
