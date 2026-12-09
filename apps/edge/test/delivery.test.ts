import { afterEach, describe, expect, it, vi } from "vitest";
import { deliver, consumeQueue, edgeErrors, tryLimitMs } from "../src/delivery";
import { kafkaRest, type Row } from "../src/collect";

const rows = [{ project_id: "s1", ts: "2026-10-22T00:00:00Z", type: "pageview" }];

describe("getting events to Kafka from the edge", () => {
  it("with a queue bound, rows go to the queue (durable, retried by Cloudflare) and nothing calls Kafka inline", async () => {
    const sent: unknown[] = [];
    const kafka: unknown[] = [];
    await deliver(rows, { queue: { send: async (b: unknown) => { sent.push(b); } }, kafka: async (r) => { kafka.push(r); }, report: () => {} });
    expect(sent).toEqual([{ region: "eu", rows }]);
    expect(kafka).toEqual([]);
  });

  it("without a queue, Kafka is tried seven times over about 25 seconds, then the failure is reported (never silently dropped)", async () => {
    let tries = 0;
    const reports: string[] = [];
    const waits: number[] = [];
    await deliver(rows, { kafka: async () => { tries++; throw new Error("Kafka REST answered 502"); }, report: (m) => { reports.push(m); }, sleep: async (ms) => { waits.push(ms); } });
    expect(tries).toBe(7);
    expect(reports).toEqual(["events not delivered to Kafka"]);
    // inside the 30 seconds a Worker may keep working after its answer
    expect(waits.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(20_000);
    expect(waits.reduce((a, b) => a + b, 0)).toBeLessThan(28_000);
  });

  it("a server restart of a few seconds loses nothing: the batch goes through on a later try", async () => {
    let tries = 0;
    const reports: string[] = [];
    const sent: unknown[] = [];
    await deliver(rows, { kafka: async (r) => { if (++tries < 5) throw new Error("Kafka REST answered 502"); sent.push(r); }, report: (m) => { reports.push(m); }, sleep: async () => {} });
    expect(sent).toEqual([rows]);
    expect(reports).toEqual([]);
  });

  it("a loss calls lost once, with the report", async () => {
    let lost = 0;
    const reports: string[] = [];
    await deliver(rows, { kafka: async () => { throw new Error("Kafka REST answered 502"); }, report: (m) => { reports.push(m); }, lost: () => { lost++; }, sleep: async () => {} });
    expect(reports).toEqual(["events not delivered to Kafka"]);
    expect(lost).toBe(1);
  });

  it("a delivery that succeeds on a later try calls neither", async () => {
    let tries = 0, lost = 0, reported = 0;
    await deliver(rows, { kafka: async () => { if (++tries < 3) throw new Error("502"); }, report: () => { reported++; }, lost: () => { lost++; }, sleep: async () => {} });
    expect({ lost, reported }).toEqual({ lost: 0, reported: 0 });
  });

  it("a queue failure that then delivers inline calls neither lost nor a loss report", async () => {
    let lost = 0;
    const reports: string[] = [];
    const sent: unknown[] = [];
    await deliver(rows, { queue: { send: async () => { throw new Error("queue down"); } }, kafka: async (r) => { sent.push(r); }, report: (m) => { reports.push(m); }, lost: () => { lost++; } });
    expect(sent).toEqual([rows]);
    expect(lost).toBe(0);
    expect(reports).toEqual(["events not queued"]);
  });

  it("the queue consumer acks what Kafka took and retries the rest", async () => {
    const acked: number[] = [];
    const retried: number[] = [];
    const msg = (i: number) => ({ body: rows, ack: () => { acked.push(i); }, retry: () => { retried.push(i); } });
    let n = 0;
    await consumeQueue({ messages: [msg(1), msg(2)] }, async () => { if (n++ === 1) throw new Error("down"); }, () => {});
    expect(acked).toEqual([1]);
    expect(retried).toEqual([2]);
  });

  it("edge errors reach the tracker only with a DSN, as an envelope", async () => {
    const posts: string[] = [];
    const f = (async (_u: string, init: RequestInit) => { posts.push(String(init.body)); return new Response(null); }) as unknown as typeof fetch;
    expect(edgeErrors(undefined, "x", f)).toBeNull();
    const r = edgeErrors("https://k@errors.example.com/3", "production", f)!;
    await r("events not delivered to Kafka", { error: "Kafka REST answered 502" });
    expect(posts.length).toBe(1);
    expect(posts[0]).toMatch(/"type":"event"/);
    expect(posts[0]).toMatch(/events not delivered/);
  });
});

describe("each project's events go to its own region (A35)", () => {
  const R = rows as never;
  it("a US project's batch reaches the US ingest only", async () => {
    const eu: unknown[] = [], us: unknown[] = [];
    await deliver(R, { kafka: { eu: async (r) => { eu.push(r); }, us: async (r) => { us.push(r); } }, report: () => {}, region: "us" });
    expect(us).toEqual([rows]);
    expect(eu).toEqual([]);
  });
  it("with no US ingest set up, a US batch is dropped and reported, never sent to the EU", async () => {
    const eu: unknown[] = [], reports: string[] = [];
    await deliver(R, { kafka: { eu: async (r) => { eu.push(r); } }, report: (m, x) => { reports.push(`${m} ${x?.region}`); }, region: "us" });
    expect(eu).toEqual([]);
    expect(reports).toEqual(["events dropped: no ingest for the region us"]);
  });
  it("a region with no ingest calls lost and the report", async () => {
    let lost = 0;
    const reports: string[] = [];
    await deliver(R, { kafka: { eu: async () => {} }, report: (m) => { reports.push(m); }, lost: () => { lost++; }, region: "us" });
    expect(lost).toBe(1);
    expect(reports).toHaveLength(1);
  });
  it("the queue's consumer sends each message to its region; a batch queued before regions is the EU's; a region without ingest waits", async () => {
    const eu: unknown[] = [], us: unknown[] = [], acked: string[] = [], retried: string[] = [];
    const m = (id: string, body: unknown) => ({ body: body as never, ack: () => void acked.push(id), retry: () => void retried.push(id) });
    await consumeQueue({ messages: [m("a", { region: "us", rows }), m("b", rows), m("c", { region: "eu", rows })] }, { eu: async (r) => { eu.push(r); }, us: async (r) => { us.push(r); } }, () => {});
    expect({ eu: eu.length, us: us.length, acked }).toEqual({ eu: 2, us: 1, acked: ["a", "b", "c"] });
    await consumeQueue({ messages: [m("d", { region: "us", rows })] }, { eu: async (r) => { eu.push(r); } }, () => {});
    expect({ eu: eu.length, retried }).toEqual({ eu: 2, retried: ["d"] });
  });
});

describe("a time limit on every try", () => {
  afterEach(() => vi.restoreAllMocks());
  /** A fake clock, and a Kafka whose tries last `hang` ? their limit : nothing; records each try's limit. */
  function run(hang: boolean, reportMs = 0) {
    let t = 0;
    const limits: number[] = [];
    const reports: string[] = [];
    let reportedAt = -1;
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => { limits.push(ms); return new AbortController().signal; });
    const kafka = async () => { if (hang) t += limits[limits.length - 1]!; throw new Error("timed out"); };
    const done = deliver(rows, { kafka, now: () => t, sleep: async (ms) => { t += ms; }, report: (m) => { reportedAt = t; t += reportMs; reports.push(m); } });
    return { done, limits, reports, at: () => reportedAt, end: () => t };
  }

  it("the limit of a try is what is left of the 27 seconds, at most 3", () => {
    expect(tryLimitMs(0)).toBe(3000);
    expect(tryLimitMs(25_250)).toBe(1750);
    expect(tryLimitMs(24_000)).toBe(3000);
  });

  it("a proxy that hangs: five tries, reported by 23.75 s", async () => {
    const r = run(true, 1_500);
    await r.done;
    expect(r.limits.length).toBe(5);
    expect(r.reports).toEqual(["events not delivered to Kafka"]);
    expect(r.at()).toBe(22_250);
    expect(r.end()).toBe(23_750);
  });

  it("refusals that fail at once still get all seven tries", async () => {
    const r = run(false, 1_500);
    await r.done;
    expect(r.limits).toEqual([3000, 3000, 3000, 3000, 3000, 3000, 1750]);
    expect(r.reports).toEqual(["events not delivered to Kafka"]);
    expect(r.end()).toBe(26_750);
  });

  it("the last try's limit is what is left of the 27 seconds", async () => {
    const r = run(false);
    await r.done;
    expect(r.limits[6]).toBe(1750);
  });

  it("a delivery never reports later than 28.5 s with a report that takes its full limit", async () => {
    for (const hang of [true, false]) {
      const r = run(hang, 1_500);
      await r.done;
      expect(r.end()).toBeLessThanOrEqual(28_500);
    }
  });

  it("a try that lands on a later attempt stops the loop", async () => {
    let tries = 0;
    const reports: string[] = [];
    await deliver(rows, { kafka: async () => { if (++tries < 3) throw new Error("502"); }, sleep: async () => {}, report: (m) => { reports.push(m); } });
    expect(tries).toBe(3);
    expect(reports).toEqual([]);
  });

  it("the tracker's POST has a limit", async () => {
    let signal: unknown;
    const f = (async (_u: string, init: RequestInit) => { signal = init.signal; return new Response(null); }) as unknown as typeof fetch;
    await edgeErrors("https://k@errors.example.com/3", "production", f)!("x");
    expect(signal).toBeInstanceOf(AbortSignal);
  });

  it("a report that hangs is cut at 1.5 seconds, and the delivery ends", async () => {
    vi.useFakeTimers();
    try {
      // AbortSignal.timeout runs on the engine's own timer: tie it to the faked one
      vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => { const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; });
      const f = ((_u: string, init: RequestInit) => new Promise((_res, rej) => { init.signal?.addEventListener("abort", () => rej(new Error("aborted"))); })) as unknown as typeof fetch;
      const tracker = edgeErrors("https://k@errors.example.com/3", "production", f)!;
      let ended = false;
      const done = deliver(rows, { kafka: async () => { throw new Error("502"); }, sleep: async () => {}, report: tracker }).then(() => { ended = true; });
      await vi.advanceTimersByTimeAsync(1_499);
      expect(ended).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await done;
      expect(ended).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it("kafkaRest passes the signal to fetch, and none without one", async () => {
    const seen: unknown[] = [];
    const f = (async (_u: string, init: RequestInit) => { seen.push(init.signal); return new Response(JSON.stringify({ offsets: [{ partition: 0, offset: 1 }] })); }) as unknown as typeof fetch;
    const sink = kafkaRest("http://k:8082", "events", undefined, f);
    const row = [{ project_id: "s1" } as Row];
    const signal = new AbortController().signal;
    await sink(row, "eu", signal);
    await sink(row);
    expect(seen[0]).toBe(signal);
    expect(seen[1]).toBeUndefined();
  });

  it("a signal that aborts ends the call", async () => {
    const f = ((_u: string, init: RequestInit) => new Promise((_res, rej) => { init.signal?.addEventListener("abort", () => rej(new Error("aborted"))); })) as unknown as typeof fetch;
    const started = Date.now();
    await expect(kafkaRest("http://k:8082", "events", undefined, f)([{ project_id: "s1" } as Row], "eu", AbortSignal.timeout(50))).rejects.toThrow("aborted");
    expect(Date.now() - started).toBeLessThan(500);
  });
});
