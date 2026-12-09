import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";

// kafkajs 2.2.4 (its last release) schedules its pending-request check `throttledUntil - Date.now()` ahead, and
// `throttledUntil` starts at -1, so with nothing throttled the timer was about -Date.now() and Node 24 warned on the
// API at boot (TimeoutNegativeWarning). Our patch (patches/kafkajs@2.2.4.patch) never asks for a negative wait.
const require = createRequire(import.meta.url);
const RequestQueue = require("kafkajs/src/network/requestQueue") as new (o: object) => {
  scheduleCheckPendingRequests(): void;
  throttledUntil: number;
  throttleCheckTimeoutId: ReturnType<typeof setTimeout> | null;
};
const logger = { namespace: () => logger, debug() {}, info() {}, warn() {}, error() {} };
const queue = () => new RequestQueue({ maxInFlightRequests: null, requestTimeout: 30_000, enforceRequestTimeout: true, clientId: "t", broker: "b:9092", logger, isConnected: () => true });

describe("kafkajs request queue timers", () => {
  const seen: Error[] = [];
  const onWarning = (w: Error) => { if (w.name === "TimeoutNegativeWarning") seen.push(w); };
  afterEach(() => { process.off("warning", onWarning); seen.length = 0; });

  it("asks for no negative wait when nothing is throttled or pending, as after every broker answer", async () => {
    process.on("warning", onWarning);
    const q = queue();
    expect(q.throttledUntil).toBe(-1);
    q.scheduleCheckPendingRequests();
    await new Promise((r) => setTimeout(r, 20));
    if (q.throttleCheckTimeoutId) clearTimeout(q.throttleCheckTimeoutId);
    expect(seen.map((w) => w.message)).toEqual([]);
  });
  it("still waits out a throttle the broker asked for", () => {
    const q = queue();
    q.throttledUntil = Date.now() + 60_000;
    q.scheduleCheckPendingRequests();
    const t = q.throttleCheckTimeoutId as unknown as { _idleTimeout: number };
    expect(t._idleTimeout).toBeGreaterThan(59_000);
    clearTimeout(q.throttleCheckTimeoutId!);
  });
});
