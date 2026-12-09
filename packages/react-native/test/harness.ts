/**
 * One app launch per test: the phone the mocks describe (globalThis.__na, read by test/stubs), React Native's globals
 * (ErrorUtils, HermesInternal, XMLHttpRequest, __DEV__), a fetch that records what leaves, and a fresh copy of the SDK.
 * Timers are fake, so the SDK's 5-second timer and an earlier launch's never fire on their own.
 */
import { afterEach, vi } from "vitest";

export type Batch = { k: string; c: Record<string, unknown> & { ap?: Record<string, unknown> }; e: Record<string, unknown>[] };
/** A batch that reached the server, and the status it answered. */
export type Sent = { url: string; headers: Record<string, string>; batch: Batch; status: number };
type Handler = (error: unknown, isFatal?: boolean) => void;
type Rejections = { onUnhandled(id: number, reason: unknown): void; onHandled(id: number): void };
/** What a crash reporter installed before the SDK leaves on the global object (Sentry's carrier). */
const REPORTERS = ["__SENTRY__"];

/** A request of the app's, as React Native's XMLHttpRequest runs it (fetch is built on it). */
export class FakeXhr {
  static made: FakeXhr[] = [];
  status = 0;
  private on: Record<string, (() => void)[]> = {};
  /** XMLHttpRequest's own open: it records the request, and answers what the wrapper must hand back. */
  open(_m: string, _u: string): unknown { FakeXhr.made.push(this); return FakeXhr.opened; }
  static opened = Symbol("open's own result");
  send() {}
  addEventListener(type: string, fn: () => void) { (this.on[type] ??= []).push(fn); }
  /** The answer: a status, or 0 for no answer at all. */
  finish(status: number) { this.status = status; for (const f of this.on.loadend ?? []) f(); }
  /** The app cancels it: React Native's XMLHttpRequest says abort, then loadend with no status. */
  abort() { for (const f of this.on.abort ?? []) f(); this.finish(0); }
}

export type Phone = {
  os?: string; version?: string | number; constants?: Record<string, unknown>; dev?: boolean;
  application?: Record<string, unknown>; device?: Record<string, unknown>; updates?: Record<string, unknown>; router?: Record<string, unknown>;
  expoConstants?: Record<string, unknown>;
  /** false: no AsyncStorage in the app. A map: what an earlier launch kept. */
  storage?: false | Map<string, string>;
  /** The app's own global handler, set before the SDK starts. */
  previous?: Handler;
  /** fetch fails (no network); `hang`: it never answers. */
  offline?: boolean | "hang";
  /** The server's answers, one a request in turn (then 204); "fail": no network for that one. */
  answers?: (number | "fail")[];
  /** AsyncStorage takes this long (ms) to answer at launch. */
  slowRead?: number;
  /** AsyncStorage's multiGet is there (it is in every version the SDK supports; the SDK falls back to getItem). */
  multiGet?: boolean;
  /** Globals another crash reporter set before the SDK started (`__SENTRY__`). */
  others?: Record<string, unknown>;
};

afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

export const settle = () => vi.advanceTimersByTimeAsync(0);

export async function launch(phone: Phone = {}) {
  vi.useFakeTimers();
  vi.resetModules();
  const sent: Sent[] = [];
  const kept = phone.storage === false ? undefined : phone.storage ?? new Map<string, string>();
  const slow = () => (phone.slowRead ? new Promise((r) => setTimeout(r, phone.slowRead)) : Promise.resolve());
  const storage = kept && {
    getItem: vi.fn(async (k: string) => { await slow(); return kept.get(k) ?? null; }),
    setItem: vi.fn(async (k: string, v: string) => void kept.set(k, v)),
    removeItem: vi.fn(async (k: string) => void kept.delete(k)),
    ...(phone.multiGet ? { multiGet: vi.fn(async (ks: string[]) => { await slow(); return ks.map((k) => [k, kept.get(k) ?? null]); }) } : {}),
  };
  const appState = new Set<(s: string) => void>();
  const g = globalThis as Record<string, unknown>;
  g.__na = {
    // Platform.constants is `platformConstants` here: `constants` is expo-constants' module.
    os: phone.os ?? "ios", version: phone.version ?? "17.4", platformConstants: phone.constants ?? {}, appState,
    application: "application" in phone ? phone.application : { applicationId: "com.example.shop", nativeApplicationVersion: "1.4.0", nativeBuildVersion: "57" },
    device: "device" in phone ? phone.device : { isDevice: true, modelName: "iPhone 15", osVersion: "17.4" },
    updates: phone.updates, router: phone.router, constants: phone.expoConstants, storage,
  };
  g.__DEV__ = phone.dev ?? false;
  for (const k of REPORTERS) delete g[k];
  Object.assign(g, phone.others);
  let handler: Handler | undefined = phone.previous;
  g.ErrorUtils = { getGlobalHandler: () => handler, setGlobalHandler: (h: Handler) => { handler = h; } };
  let rejections: Rejections | undefined;
  g.HermesInternal = { enablePromiseRejectionTracker: (o: Rejections) => { rejections = o; } };
  FakeXhr.made = [];
  g.XMLHttpRequest = class extends FakeXhr {};
  g.fetch = vi.fn(async (url: string, init: { headers: Record<string, string>; body: string }) => {
    if (phone.offline === "hang") return new Promise(() => {});
    const answer = phone.answers?.shift() ?? 204;
    if (phone.offline || answer === "fail") throw new TypeError("Network request failed");
    sent.push({ url, headers: init.headers, batch: JSON.parse(init.body) as Batch, status: answer });
    return { status: answer };
  });
  const sdk = await import("../src/index");
  return {
    sdk, sent, storage, kept,
    /** Every event sent so far, in order. */
    events: () => sent.filter((s) => s.status < 500).flatMap((s) => s.batch.e),
    /** The app goes to the background (AppState), and what that sends has gone. */
    background: async () => { for (const f of appState) f("background"); await settle(); },
    /** React Native's global handler as it stands (ours, once the SDK is in). */
    handler: () => handler!,
    /** Hermes's rejection tracker, if the SDK installed one. */
    rejections: () => rejections,
    xhr: (method: string, url: string) => { const x = new (g.XMLHttpRequest as typeof FakeXhr)(); x.open(method, url); x.send(); return x; },
  };
}
