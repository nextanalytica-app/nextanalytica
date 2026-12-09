/** The queue and the sends. Nothing here ever throws into the caller or waits for the network on its behalf. */
import { byteLength, type WireCall } from "./record.js";

/** The version of this package, kept equal to package.json's by a test. It is the SDK's name on the wire: "ts/" + VERSION. */
export const VERSION = "0.1.0";
export const MAX_CALLS = 50, MAX_BYTES = 65_536, MAX_QUEUE = 1_000;
const SEND_AFTER_MS = 5_000, TIMEOUT_MS = 3_000, RETRY_AFTER_MS = 1_000;

/**
 * The request bodies for `calls`, in order. Greedy: a call starts the next body when this one would pass 50 calls or
 * 65,536 bytes of UTF-8. A call is bounded far below the cap (under 8 KB), so no body is ever one call over it.
 */
export function cut(sdk: string, calls: WireCall[]): string[] {
  return pack(sdk, calls).map(b => b.body);
}

function pack(sdk: string, calls: WireCall[]): { body: string; n: number }[] {
  const head = byteLength(`{"sdk":${JSON.stringify(sdk)},"calls":[`) + 2; // the opening and the closing `]}`
  const out: { body: string; n: number }[] = [];
  let group: WireCall[] = [], size = head;
  const close = () => { if (group.length) out.push({ body: JSON.stringify({ sdk, calls: group }), n: group.length }); group = []; size = head; };
  for (const call of calls) {
    const own = byteLength(JSON.stringify(call));
    if (group.length && (group.length >= MAX_CALLS || size + 1 + own > MAX_BYTES)) close();
    size += own + (group.length ? 1 : 0); // a comma between calls
    group.push(call);
  }
  close();
  return out;
}

export function createSender(o: { key: string; endpoint: string; fetch: typeof fetch; onError: (e: unknown) => void; sdk?: string;
  setTimeout?: typeof setTimeout }): { add(c: WireCall): void; flush(): Promise<void>; stop(): Promise<void>; queued(): number } {
  const sdk = o.sdk ?? `ts/${VERSION}`, timeout = o.setTimeout ?? globalThis.setTimeout;
  const headers = { authorization: `Bearer ${o.key}`, "content-type": "application/json" };
  const queue: WireCall[] = [];
  // The 5 second timer: `pending` while one is set, and a timer that fires after a `disarm` (a flush or a full batch) is ignored.
  let generation = 0, pending = false, busy: Promise<void> | undefined;
  const disarm = () => { generation++; pending = false; };

  const report = (e: unknown) => { try { o.onError(e); } catch { /* the caller's handler must not break the SDK */ } };
  // Timers never keep the process alive.
  const later = (fn: () => void, ms: number) => { (timeout(fn, ms) as { unref?: () => void } | undefined)?.unref?.(); };

  /** One attempt: null when the edge took it, else whether the failure is worth one more try. */
  async function attempt(body: string): Promise<{ retry: boolean; why: string } | null> {
    try {
      const res = await o.fetch(o.endpoint, { method: "POST", headers, body, signal: AbortSignal.timeout(TIMEOUT_MS) });
      try { void Promise.resolve(res.body?.cancel()).catch(() => {}); } catch { /* the body is not needed */ }
      if (res.status >= 200 && res.status < 300) return null;
      return { retry: res.status === 429 || res.status >= 500, why: `status ${res.status}` };
    } catch (e) {
      return { retry: true, why: e instanceof Error ? e.message : String(e) };
    }
  }

  async function post(body: string, n: number): Promise<void> {
    let failed = await attempt(body);
    if (failed?.retry) {
      await new Promise<void>(resolve => later(resolve, RETRY_AFTER_MS));
      failed = await attempt(body); // the same body, so the same ids: the table's key absorbs a call the first try did land
    }
    if (failed) report(new Error(`mcp-analytics: dropped ${n} call${n === 1 ? "" : "s"}: ${failed.why}`));
  }

  // How many of the calls queued when a flush (or the 5 second timer) asked are still to go; a send that ends sends no
  // later arrival unless 50 are waiting, so a steady trickle is batched by the timer, not sent one by one.
  let quota = 0;

  async function run(): Promise<void> {
    try {
      while (queue.length && (queue.length >= MAX_CALLS || quota > 0)) {
        const first = pack(sdk, queue.slice(0, MAX_CALLS))[0]!;
        queue.splice(0, first.n);
        quota = Math.max(0, quota - first.n);
        await post(first.body, first.n);
      }
    } catch (e) { report(e); } finally {
      busy = undefined;
      quota = 0;
      if (queue.length && !pending) arm();
    }
  }

  // One send at a time; what is queued meanwhile waits for 50 or for the timer.
  const drain = () => busy ?? (queue.length ? (busy = run()) : Promise.resolve());
  /** Sends what is queued now (not what arrives later). */
  const sendNow = () => { quota = queue.length; return drain(); };
  const arm = () => {
    pending = true;
    const g = generation;
    later(() => { if (g === generation) { pending = false; void sendNow(); } }, SEND_AFTER_MS);
  };
  // Work for the sender's own bookkeeping runs after the tool call has returned, never on its path.
  const defer = (fn: () => void) => { (globalThis.setTimeout(fn, 0) as { unref?: () => void } | undefined)?.unref?.(); };
  let scheduled = false;

  const flush = async () => { disarm(); await sendNow(); };
  return {
    add(c) {
      queue.push(c);
      if (queue.length > MAX_QUEUE) { queue.shift(); defer(() => report(new Error("mcp-analytics: queue full, dropped 1 call"))); }
      if (queue.length >= MAX_CALLS) {
        if (!scheduled) { scheduled = true; defer(() => { scheduled = false; disarm(); void drain(); }); }
      } else if (!pending) arm();
    },
    flush,
    stop: flush,
    queued: () => queue.length,
  };
}
