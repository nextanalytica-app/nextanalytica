import { AppState } from "react-native";
import { createTracker, type Options } from "@nextanalytica/tracker/core";
import { appFacts } from "./device";
import { asyncStorage, createAppEnv, ENDPOINT, VERSION } from "./env";
import { watchErrors } from "./errors";
import { watchRequests } from "./requests";

export type InitOptions = {
  /** Your app's own API hosts (`api.example.com`, subdomains included): requests to them that fail (5xx, or no answer) are reported. None by default. */
  apiHosts?: string[];
  /** The release, when the app names its own; by default its `version+build` (`1.4.0+57`), with `.ota-` and the update's id after an over-the-air update. */
  release?: string;
  /** Where batches go; `https://t.nextanalytica.app/e` by default. */
  endpoint?: string;
  /** The app's id (the iOS bundle id or Android application id), when expo-application isn't installed. */
  appId?: string;
  /** The app's version (`1.4.0`), when expo-application isn't installed. */
  version?: string;
  /** The app's build number (`57`), when expo-application isn't installed. */
  build?: string;
  /**
   * Report unhandled promise rejections (Hermes), true by default. Hermes keeps one rejection tracker: with another
   * crash reporter that takes it, pass false (Sentry is recognized and left alone without it).
   */
  captureRejections?: boolean;
};
export type Props = Record<string, unknown>;
export type Tracker = {
  /** A screen view: `route` is its path (`/settings/profile`), `/<name>` by default; the name is its title. */
  screen(name: string, route?: string): void;
  track(name: string, props?: Props): void;
  /** The signed-in user (only after a yes). */
  identify(id: string, props?: Props): void;
  /** Sign-out: the next person on this phone starts afresh. */
  reset(): void;
  consent(answer: "granted" | "denied"): void;
  /** Sends what waits now. */
  flush(): void;
};

const dev = () => (globalThis as { __DEV__?: unknown }).__DEV__ === true;
const said = new Set<string>();
/** Once per message, and only in a development build: a warning for what stops the SDK, a note for the rest. */
const say = (m: string, how: "warn" | "info" = "warn") => { if (dev() && !said.has(m)) { said.add(m); console[how](`[nextanalytica] ${m}`); } };
/** Nothing the SDK does may throw into the app. */
const safe = <A extends unknown[]>(f: (...a: A) => void) => (...a: A): void => { try { f(...a); } catch { /* ours */ } };
const OFF: Tracker = { screen() {}, track() {}, identify() {}, reset() {}, consent() {}, flush() {} };
const locale = () => { try { return Intl.DateTimeFormat().resolvedOptions().locale; } catch { return undefined; } };

let current: Tracker | undefined;

/**
 * Starts the SDK, once (a second call returns the first one's tracker). Without consent it counts the visit as the
 * web tag does, keeping nothing on the phone; `consent("granted")` keeps a random device id. Batches leave every 5
 * seconds, when 50 events wait and when the app goes to the background.
 */
export function init(projectKey: string, o: InitOptions = {}): Tracker {
  if (!current) try { current = start(projectKey, o); } catch { current = OFF; }
  return current;
}

function start(key: string, o: InitOptions): Tracker {
  const facts = appFacts(o);
  if (typeof facts === "string") { say(facts); return OFF; }
  const endpoint = o.endpoint ?? ENDPOINT;
  const phone = createAppEnv({ endpoint, userAgent: facts.userAgent, storage: asyncStorage() });
  // Not cookieless until what was kept is read, so the core makes no id of its own before it knows the kept one.
  const opts: Options = { version: VERSION, release: facts.release, app: facts.app, cookieless: false };
  const t = createTracker(key, phone.env, opts);
  let path = "/", last = "";
  const lang = locale();
  const flush = () => { t.flush(); phone.drain(); };
  // Who the person is (identify, reset) needs the answer and the id kept earlier, which the core sees only once the
  // phone is read (at most 3 s, usually a few milliseconds): until then the app's calls (screens, events, identify,
  // reset) and its errors wait here and run in their order right after it, so a screen after a sign-out never carries
  // the old id and an error keeps its screen. Each keeps the time it was made.
  let pending: (() => void)[] | undefined = [];
  const once = (f: () => void) => {
    if (!pending) f();
    else if (pending.length < 200) { const made = Date.now(); pending.push(() => phone.at(made, f)); }
  };
  // A fatal error ends the app: it can't wait for the phone, so counting starts at once (cookieless until it is read).
  const urgent = () => { phone.hurry(); flush(); };
  AppState.addEventListener("change", safe((s: string) => { if (s === "background") flush(); }));
  try { watchErrors((m, s, st) => once(() => t.error(path, m, s, st)), urgent, { dev: dev(), rejections: o.captureRejections !== false, say: (m) => say(m, "info") }); } catch { /* none on this phone */ }
  try { watchRequests(o.apiHosts ?? [], endpoint, (m, p, status) => once(() => t.request(path, m, p, status))); } catch { /* none */ }
  phone.load(() => {
    opts.cookieless = true;
    const calls = pending ?? [];
    pending = undefined;
    for (const f of calls) try { f(); } catch { /* ours */ }
    flush();
  });
  setInterval(safe(flush), 5000);
  return {
    screen: safe((name: string, route?: string) => once(() => {
      const p = route || `/${name}`;
      // The same screen again (a change of its params) is not a new view.
      if (`${p}\n${name}` === last) return;
      last = `${p}\n${name}`; path = p;
      t.pageview(p, "", undefined, undefined, { title: name, language: lang });
    })),
    track: safe((name: string, props?: Props) => once(() => t.track(path, name, props))),
    identify: safe((id: string, props?: Props) => once(() => t.identify(path, id, props))),
    reset: safe(() => once(() => { t.reset(); last = ""; })),
    consent: safe((answer: "granted" | "denied") => { phone.consent(answer === "granted"); flush(); }),
    flush: safe(flush),
  };
}

const sdk = (): Tracker => { if (!current) say("call init(projectKey) or render <NextanalyticsProvider> first."); return current ?? OFF; };
export const screen = (name: string, route?: string) => sdk().screen(name, route);
export const track = (name: string, props?: Props) => sdk().track(name, props);
export const identify = (id: string, props?: Props) => sdk().identify(id, props);
export const reset = () => sdk().reset();
export const consent = (answer: "granted" | "denied") => sdk().consent(answer);
