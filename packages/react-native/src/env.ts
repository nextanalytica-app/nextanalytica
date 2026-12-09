import type { Env } from "@nextanalytica/tracker/core";

/** The SDK's version, in its User-Agent and in every batch (package.json's; a test keeps them equal). */
export const VERSION = "0.1.0";
export const ENDPOINT = "https://t.nextanalytica.app/e";

/** AsyncStorage is the app's too: our keys carry a prefix. */
const PREFIX = "@nextanalytica/";
/**
 * What is ever kept on the phone, and only after a yes: core.ts's device keys and the batches not yet sent. Not the
 * answer itself: the app says it at every launch (its consent screen keeps it), as a website does.
 */
const KEYS = ["na_id", "na_uid", "na_g", "na_q"];
/** Batches waiting for the network, at most (each up to 50 events): the oldest go first. */
const OUTBOX = 20;
/** How long the SDK waits for AsyncStorage at launch before it counts without what was kept. */
const READ_MS = 3000;
/** How long a batch may take: one the network never answers is cancelled and tried again on the next flush. */
const SEND_MS = 15_000;

export type KV = {
  getItem(k: string): Promise<string | null>; setItem(k: string, v: string): Promise<void>; removeItem(k: string): Promise<void>;
  multiGet?(ks: readonly string[]): Promise<readonly (readonly [string, string | null])[]>;
};

/** AsyncStorage, when the app has it (an optional peer); without it everything stays in memory, for this launch. */
export function asyncStorage(): KV | undefined {
  try {
    const m = require("@react-native-async-storage/async-storage");
    const s = m?.default ?? m;
    return typeof s?.getItem === "function" && typeof s.setItem === "function" && typeof s.removeItem === "function" ? s : undefined;
  } catch {
    return undefined;
  }
}

const random = (): string => {
  try {
    const id = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID?.();
    if (id) return id;
  } catch { /* none on this phone */ }
  let s = "";
  for (let i = 0; i < 32; i++) s += Math.floor(Math.random() * 16).toString(16);
  return s;
};
const list = (s: string | undefined): string[] => {
  try { const x = JSON.parse(s ?? "[]"); return Array.isArray(x) ? x.filter((b) => typeof b === "string") : []; } catch { return []; }
};

/**
 * The tracker core's `Env` on a phone. The session lives in memory (one per launch). Nothing is written to the phone
 * before a yes: the device keys and the batches the network didn't take go to AsyncStorage only after `consent(true)`,
 * and a no removes them. An id kept after an earlier launch's yes is the visitor's again once this launch says yes. Until what an earlier launch kept is read, `consent()` is open (null), so the
 * core holds events in memory and makes no id: an id kept earlier is never replaced by a new one.
 *
 * Batches leave by `fetch`, one at a time, with the SDK's User-Agent (the edge knows an app batch by it) and no Origin;
 * one the network didn't take, didn't answer in 15 seconds or answered with a 5xx stays in line for the next flush (a
 * 4xx is a bad batch: it goes).
 */
export function createAppEnv(o: { endpoint: string; userAgent: string; storage?: KV }) {
  const kept = new Map<string, string>(), tab = new Map<string, string>(), touched = new Set<string>();
  let answer: boolean | null = null, ready = !o.storage, outbox: string[] = [], sending = false;
  /** The time a replayed call was made (`at`), which the core stamps instead of now. */
  let madeAt: number | undefined;
  /** Counting started before the phone was read (a fatal error): cookieless until it is. */
  let early = false, hurry = () => {};
  const disk = (f: (s: KV) => Promise<unknown>) => {
    if (o.storage) try { void f(o.storage).catch(() => {}); } catch { /* AsyncStorage broken: memory only */ }
  };
  const put = (k: string, v: string) => { kept.set(k, v); touched.add(k); if (answer === true) disk((s) => s.setItem(PREFIX + k, v)); };
  const drop = (k: string) => { touched.add(k); if (kept.delete(k)) disk((s) => s.removeItem(PREFIX + k)); };
  /**
   * The waiting batches, on the phone after a yes. Not before the phone is read: what an earlier launch kept would be
   * overwritten or removed before it is merged in.
   */
  const save = () => { if (ready && answer === true) { if (outbox.length) put("na_q", JSON.stringify(outbox)); else drop("na_q"); } };
  const drain = () => {
    if (sending || !outbox.length) return;
    const body = outbox[0]!;
    const cancel = typeof AbortController === "function" ? new AbortController() : undefined;
    let over = false;
    const done = (taken: boolean) => {
      if (over) return;
      over = true; sending = false;
      clearTimeout(timer);
      if (!taken) return;
      const i = outbox.indexOf(body);
      if (i >= 0) outbox.splice(i, 1);
      // Without a yes nothing may be written, but a removal may: once one batch an earlier launch kept is sent, the
      // rest stay in memory only, so a crash or another launch without a yes can't send that one twice.
      if (answer === true) save(); else drop("na_q");
      drain();
    };
    const timer = setTimeout(() => { try { cancel?.abort(); } catch { /* ours */ } done(false); }, SEND_MS);
    sending = true;
    try {
      fetch(o.endpoint, { method: "POST", headers: { "Content-Type": "text/plain;charset=UTF-8", "User-Agent": o.userAgent }, body, signal: cancel?.signal })
        // A 5xx is the server's trouble: the batch waits for the next try. A 4xx is a bad batch: it goes.
        .then((r) => done(!((r?.status ?? 0) >= 500)), () => done(false));
    } catch { done(false); }
  };
  const env: Env = {
    now: () => madeAt ?? Date.now(),
    random,
    // While counting early, a yes waits for the id kept earlier: until the phone is read the visit is cookieless.
    consent: () => (!ready ? null : early && answer === true ? null : answer),
    store: { get: (k) => tab.get(k) ?? null, set: (k, v) => void tab.set(k, v), del: (k) => void tab.delete(k) },
    persist: { get: (k) => kept.get(k) ?? null, set: put, del: drop },
    send: (body) => {
      outbox.push(body);
      if (outbox.length > OUTBOX) outbox = outbox.slice(-OUTBOX);
      save();
      drain();
    },
  };
  return {
    env,
    drain,
    /** Runs `f` as if at time `t` (a call made while the phone was read keeps its own time). */
    at(t: number, f: () => void) { madeAt = t; try { f(); } finally { madeAt = undefined; } },
    /** Starts counting now, without waiting for the phone (cookieless until it is read): a fatal error can't wait. */
    hurry: () => hurry(),
    /** The person's answer for this launch: after a yes what waits is kept on the phone; a no removes everything the SDK kept. */
    consent(on: boolean) {
      answer = on;
      if (on) { save(); return; }
      outbox = [];
      for (const k of KEYS) { kept.delete(k); touched.add(k); disk((s) => s.removeItem(PREFIX + k)); }
    },
    /** Reads what an earlier launch kept (at most `READ_MS`), then `then()`. What this launch already changed wins. */
    load(then: () => void) {
      if (ready) return then();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => { if (ready) return; ready = true; clearTimeout(timer); save(); drain(); then(); };
      hurry = () => { if (!ready) { early = true; finish(); } };
      timer = setTimeout(finish, READ_MS);
      try {
        const s = o.storage!, names = KEYS.map((k) => PREFIX + k);
        const read = typeof s.multiGet === "function"
          ? s.multiGet(names).then((pairs) => names.map((n) => pairs.find((p) => p[0] === n)?.[1] ?? null))
          : Promise.all(names.map((n) => s.getItem(n)));
        read.then((vals) => {
          if (ready && !early) return; // too late: this launch went on without it
          KEYS.forEach((k, i) => { const v = vals[i]; if (typeof v === "string" && k !== "na_q" && !touched.has(k)) kept.set(k, v); });
          // The batches an earlier launch kept always join the line (unless this launch said no), without the ones this
          // launch already holds (a fatal error's, kept after a yes before the phone was read): none goes twice.
          const q = vals[KEYS.indexOf("na_q")];
          if (typeof q === "string" && answer !== false) {
            kept.set("na_q", q);
            outbox = [...list(q).filter((b) => !outbox.includes(b)), ...outbox].slice(-OUTBOX);
          }
          early = false;
          if (ready) { save(); drain(); } else finish();
        }, () => { early = false; finish(); });
      } catch { finish(); }
    },
  };
}
