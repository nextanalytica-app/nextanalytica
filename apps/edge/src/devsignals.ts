import { phoneScrub } from "@nextanalytica/core/personal-scrub";
import type { WireBatch } from "@nextanalytica/tracker/wire";
import { scrubPath, scrubText } from "./guard";

/** What a development host's batch tells the App API: one thing that went wrong or was measured, on a page. */
export type DevSignal = { path: string; kind: "error" | "request" | "status" | "vital"; text: string };
/** Tells the API what a development host's batch showed (`app`: a development build's, on `<platform>.<app id>`). Fire and forget. */
export type Signals = (key: string, host: string, signals: DevSignal[], app?: boolean) => void;

const MAX_SIGNALS = 20, MAX_TEXT = 300;
const VITALS = ["lcp", "inp", "cls", "fcp", "ttfb"] as const;
const text = (s: string) => phoneScrub(scrubText(s)).slice(0, MAX_TEXT);

/**
 * The few things in a development host's batch worth showing the developer's agent: errors, failed requests, error
 * statuses and vitals, at most 20 per batch and 300 characters each. The edge scrubs them itself, as it does a stored row's:
 * the batch isn't trusted to have been scrubbed.
 */
export function devSignals(b: WireBatch): DevSignal[] {
  const out: DevSignal[] = [];
  for (const e of b.e) {
    if (out.length >= MAX_SIGNALS) break;
    const path = scrubPath(e.p.split("?")[0]!).slice(0, MAX_TEXT) || "/";
    if (e.t === "error" && e.err) out.push(e.ek === "request" ? { path, kind: "request", text: text(e.err) } : { path, kind: "error", text: text(e.es ? `${e.err} at ${e.es}` : e.err) });
    else if (e.t === "pageview" && e.ps !== undefined && e.ps >= 400) out.push({ path, kind: "status", text: String(e.ps) });
    if (e.vt && out.length < MAX_SIGNALS) {
      const v = VITALS.filter((m) => e.vt![m] !== undefined).map((m) => `${m}=${e.vt![m]}`).join(" ");
      if (v) out.push({ path, kind: "vital", text: v });
    }
  }
  return out;
}
