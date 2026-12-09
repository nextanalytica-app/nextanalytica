/**
 * The tracker's wire format (v1, DATA-ARCHITECTURE §7.2 and §7.18): what the script sends and the edge checks. Short
 * names keep the script and the requests small. Never in it: what a person typed, an IP, a cookie. The edge adds the
 * project, the time it arrived, the place (from the IP, which it then drops), the browser, OS and device (from the user
 * agent, also dropped), the channel, and the project's time zone and retention.
 */
export type EventType = "pageview" | "leave" | "click" | "form" | "vital" | "error" | "custom" | "order" | "identify" | "group" | "set";
export type Utm = { s?: string; m?: string; c?: string; ct?: string; tm?: string };
export type FormStep = "start" | "field" | "submit" | "abandon";

/** The app a phone batch comes from (React Native); a browser batch has none. `id`: the bundle id or package name; `v`, `b`: version and build; `os`, `osv`, `dm`: system, its version, device model; `dev`: a development build. */
export type AppContext = { id: string; pl: "ios" | "android"; v?: string; b?: string; os?: string; osv?: string; dm?: string; dev?: boolean };

/** The session's context, once per batch (a batch never spans two sessions). */
export type WireContext = {
  /** Session start (ms), the entry referrer and UTM, the ad click id's kind (gclid…) and its value. */
  ss?: number; sr?: string; su?: Utm; ck?: string; cv?: string;
  /** The app's release (a commit, a version; at most 80 characters of A-Z a-z 0-9 . _ : + / @ -, not starting with marker:; the edge drops any other), from the tag line's `data-release`. */
  rl?: string;
  /** The app, when the batch comes from one (the edge drops an invalid one, and with it the batch's route). */
  ap?: AppContext;
  /** Language, consent mode (granted | none), the script's version. */
  lg?: string; cs?: "granted" | "none"; v?: string;
  /** The groups the site said the person acts for, type to key (only with consent). */
  g?: Record<string, string>;
  /** The browser says a script drives it (`navigator.webdriver`, W3C WebDriver §4): the edge files the visit as a bot. */
  au?: 1;
};

export type WireEvent = {
  t: EventType;
  /** Milliseconds since the epoch, the browser's clock (the edge clamps it to now ± a day). */
  ts: number;
  /**
   * A session (this tab, until 30 minutes idle) and a visitor: before consent the session's own id, after it the
   * first-party `na_id`. `di` is the distinct id, sent only with consent: the site's user id once identified, else `na_id`.
   */
  sid: string; vid: string; di?: string;
  p: string;
  /** The page view it belongs to, its number in the session, the host, title and HTTP status. */
  pv?: string; sq?: number; h?: string; ti?: string; ps?: number;
  /** A page view's own referrer and UTM (another site's only), and the device class. */
  r?: string; u?: Utm; d?: "desktop" | "mobile" | "tablet";
  /** Leave: time in front (ms) and the deepest scroll (0 to 100). */
  ms?: number; md?: number;
  /** A click's name (outbound, tel, mailto, download, or `data-na-event`), a form's step, a custom event's name. */
  n?: string;
  /** Click: the link's host (outbound only) and a download's file type. */
  th?: string; fx?: string;
  /** Form: its id and the field reached (name or label, never the value). */
  fi?: string; fl?: string;
  /** Web Vitals, final for the page view. */
  vt?: { lcp?: number; inp?: number; cls?: number; fcp?: number; ttfb?: number };
  /** An uncaught error's message (scrubbed) and where it was thrown (file:line:column). */
  err?: string; es?: string;
  /** An app error's stack (scrubbed, at most 4096 characters). */
  st?: string;
  /** An error event's kind: `request` is a same-origin request that failed (`err` is "METHOD /path → status"). */
  ek?: "request";
  /** Custom event: up to 10 short properties; custom and order: value and currency; order: its reference. */
  pr?: Record<string, string>; gv?: number; cu?: string; rf?: string;
  /** identify: the anonymous id it links (`na_id`); identify and set: person properties. */
  ai?: string; pp?: Record<string, string>;
  /** group: the group's type, key and properties. */
  gt?: string; gk?: string; gp?: Record<string, string>;
};
export type WireBatch = { k: string; c?: WireContext; e: WireEvent[] };

export const MAX_BATCH = 50;
export const TYPES: readonly EventType[] = ["pageview", "leave", "click", "form", "vital", "error", "custom", "order", "identify", "group", "set"];
export const FORM_STEPS: readonly FormStep[] = ["start", "field", "submit", "abandon"];

/**
 * A release label, wherever one enters (the tag's `rl`, a server event's or a CDP call's release, mark_release): a
 * commit, a version or a build, never prose. check_release answers with it, so it can't carry words for the agent.
 * `marker:` starts only the labels check_release gives mark_release's markers, so no sender can pose as one.
 */
export const RELEASE_LABEL = /^(?!marker:)[A-Za-z0-9._:+/@-]{1,80}$/;

const long = (s: unknown, n: number) => typeof s === "string" && s.length > n;
const many = (o: unknown, n: number) => Object.keys(o ?? {}).length > n;

/**
 * A project key's shape: `na_` and base62, as the App API makes them (`newPixelKey`, 28 characters); `msc_`/`sk_` are
 * the test fixtures' older shape. Only the shape: whether a key exists is the edge's key list.
 */
export const PROJECT_KEY = /^(na_[A-Za-z0-9]{8,64}|(msc|sk)_[a-z0-9_]{3,40})$/;

/** Checks a batch from the outside world; returns the reason it's refused, or null. */
export function invalid(b: unknown): string | null {
  if (!b || typeof b !== "object") return "not an object";
  const x = b as WireBatch;
  if (typeof x.k !== "string" || !PROJECT_KEY.test(x.k)) return "bad project key";
  if (x.c !== undefined && (typeof x.c !== "object" || x.c === null)) return "bad context";
  if (x.c && (long(x.c.sr, 512) || long(x.c.cv, 200) || many(x.c.g, 5))) return "context too long";
  if (!Array.isArray(x.e) || !x.e.length || x.e.length > MAX_BATCH) return "bad events";
  for (const e of x.e) {
    if (!e || !TYPES.includes(e.t) || typeof e.ts !== "number" || typeof e.sid !== "string" || typeof e.vid !== "string" || typeof e.p !== "string") return "bad event";
    if (e.sid.length > 64 || e.vid.length > 64 || e.p.length > 2048 || long(e.di, 200) || long(e.err, 500) || long(e.st, 4096) || long(e.ti, 200) || long(e.n, 60) || long(e.fl, 100)) return "event too long";
    if (many(e.pr, 10) || many(e.pp, 20) || many(e.gp, 20)) return "too many properties";
    if (e.t === "form" && !FORM_STEPS.includes(e.n as FormStep)) return "bad form step";
  }
  return null;
}
