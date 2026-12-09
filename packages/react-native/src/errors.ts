type Report = (message: string, source?: string, stack?: string) => void;
type Handler = (error: unknown, isFatal?: boolean) => void;
type Rn = {
  ErrorUtils?: { getGlobalHandler?(): Handler | undefined; setGlobalHandler?(h: Handler): void };
  HermesInternal?: { enablePromiseRejectionTracker?(o: { allRejections: boolean; onUnhandled(id: number, reason: unknown): void; onHandled(id: number): void }): void };
};
/**
 * Crash reporters known to take Hermes's promise rejection tracker, by what they leave on the global object. Hermes
 * keeps one tracker, so taking it would silently switch theirs off. Sentry's carrier (`__SENTRY__`) is the one we know
 * to look for; another reporter is named with `captureRejections: false`.
 */
const REPORTERS = ["__SENTRY__"];

/**
 * Where an error was thrown, from its stack's top frame with a place: the file (a bundle URL without its host, query
 * or Metro's `//&` options), line and column. Hermes writes `at fn (file:1:2)` or `at fn (address at file:1:2)`, JSC
 * `fn@file:1:2`; frames without a place (`native`) are skipped.
 */
export function where(stack?: string): string | undefined {
  for (const line of (stack ?? "").split("\n")) {
    const l = line.trim();
    const loc = l.startsWith("at ") ? (/\(([^()]*)\)$/.exec(l)?.[1] ?? l.slice(3)) : l.includes("@") ? l.slice(l.indexOf("@") + 1) : "";
    const m = /^(?:address at )?(.*?):(\d+):(\d+)$/.exec(loc);
    if (m) return `${m[1]!.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, "").split(/[?#]|\/\/&/)[0]}:${m[2]}:${m[3]}`;
  }
  return undefined;
}

/** The text an error is grouped by (its kind, unless a plain Error, and its message), where it was thrown, its stack. */
function describe(e: unknown, fallback: string): [string, string | undefined, string | undefined] {
  const x = (typeof e === "object" && e !== null ? e : {}) as { name?: unknown; message?: unknown; stack?: unknown };
  const stack = typeof x.stack === "string" ? x.stack : undefined;
  const message = typeof x.message === "string" && x.message ? x.message : fallback;
  return [typeof x.name === "string" && x.name && x.name !== "Error" && x.message ? `${x.name}: ${message}` : message, where(stack), stack];
}

/**
 * JavaScript errors: React Native's global handler (ours first, then the app's previous one, which runs even if ours
 * fails; a fatal error is sent at once, before the app goes), and unhandled promise rejections through Hermes, unless
 * `rejections` is false or another crash reporter is there (Hermes keeps one tracker: theirs stays). Taking the
 * tracker over replaces React Native's own messages in development, so those two messages are kept here.
 * `say`: a note for a development build.
 */
export function watchErrors(report: Report, flush: () => void, o: { dev: boolean; rejections: boolean; say(m: string): void }): void {
  const g = globalThis as Rn;
  const send = (e: unknown, fallback: string, fatal: boolean) => {
    try {
      const [message, source, stack] = describe(e, fallback);
      report(message, source, stack);
      if (fatal) flush();
    } catch { /* never into the app */ }
  };
  const eu = g.ErrorUtils;
  if (typeof eu?.setGlobalHandler === "function") {
    const previous = eu.getGlobalHandler?.();
    eu.setGlobalHandler((error, isFatal) => {
      send(error, "error", !!isFatal);
      previous?.(error, isFatal);
    });
  }
  const hermes = g.HermesInternal;
  if (!o.rejections || typeof hermes?.enablePromiseRejectionTracker !== "function") return;
  const other = REPORTERS.find((k) => (globalThis as Record<string, unknown>)[k] !== undefined);
  if (other) { o.say(`another crash reporter (${other}) tracks unhandled promise rejections, so nextanalytica leaves them to it.`); return; }
  const warn = (m: string) => { if (o.dev) try { console.warn(m); } catch { /* ours */ } };
  hermes.enablePromiseRejectionTracker({
    allRejections: true,
    onUnhandled: (id, reason) => {
      send(reason, "unhandled rejection", false);
      warn(`Possible unhandled promise rejection (id: ${id}):\n${describe(reason, String(reason))[2] ?? String(reason)}`);
    },
    onHandled: (id) => warn(`Promise rejection handled (id: ${id})\nThis means you can ignore any previous messages of the form "Possible unhandled promise rejection (id: ${id}):"`),
  });
}
