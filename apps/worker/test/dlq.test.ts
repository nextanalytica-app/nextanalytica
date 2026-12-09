import { describe, expect, it } from "vitest";
import { dlqSamples, type OffsetsAdmin } from "../src/dlq.ts";

/** Two partitions holding offsets 0–9 and 2–4; the first message at or after a time is given per partition. */
const admin = (at: Record<number, string>): OffsetsAdmin => ({
  fetchTopicOffsets: async () => [{ partition: 0, offset: "10", high: "10", low: "0" }, { partition: 1, offset: "5", high: "5", low: "2" }],
  fetchTopicOffsetsByTimestamp: async () => Object.entries(at).map(([p, offset]) => ({ partition: Number(p), offset })),
});

describe("the dead-letter topic's size", () => {
  it("counts what arrived in the last day, and what it holds", async () => {
    expect(await dlqSamples(admin({ 0: "7", 1: "5" }), "events-dlq", Date.UTC(2026, 10, 30))).toEqual([
      { name: "na_dlq_messages_24h", labels: { topic: "events-dlq" }, value: 3 },
      { name: "na_dlq_messages", labels: { topic: "events-dlq" }, value: 13 },
    ]);
  });
  it("a partition with nothing that new answers -1: nothing new there", async () => {
    expect((await dlqSamples(admin({ 0: "-1", 1: "-1" }), "events-dlq", 0))[0]!.value).toBe(0);
  });
});
