import { trim } from "./config";
import { scrub, scrubUrl } from "./scrub";
import { MAX_BATCH, RELEASE_LABEL, type AppContext, type FormStep, type Utm, type WireContext, type WireEvent } from "./wire";

/**
 * The tracker's logic without the browser, so it is tested in Node: a queue that sends in batches (on a timer, when
 * full, when the page hides, and whenever the session changes, so a batch is one session's), consent first (nothing
 * leaves before it unless the line is cookieless, nothing is kept on the device before it, a no forgets what a yes
 * stored, and a Global Privacy Control signal is a no), a session that ends after 30 idle minutes, and one rule above
 * all: no typed text, ever.
 *
 * Identity (DATA-ARCHITECTURE §7.18): before consent there is no first-party id and no distinct id; the visitor is the
 * session, and the edge counts it with a daily hash. After a yes the tracker makes a random first-party id, `na_id`
 * (kept by the browser in a cookie and localStorage for 13 months, browser.ts), and every event carries a distinct id:
 * the site's user id once `identify` named one, else `na_id`. `identify`, `group`, `setPersonProperties` and `reset`
 * do nothing without consent.
 *
 * Each batch carries the session's context once: its start, where it came from (the entry referrer, UTM and ad click
 * id), the language, the consent mode and the groups. Each page view gets an id and a number, and every event on that
 * page carries the id.
 */
export type Env = {
  now(): number;
  send(body: string): void;
  random(): string;
  /** null: not decided yet; the queue waits (and keeps at most a page's worth). */
  consent(): boolean | null;
  /** The tab's session (sessionStorage in the browser). */
  store: { get(k: string): string | null; set(k: string, v: string): void; del(k: string): void };
  /** The device, written only with consent (localStorage, and a cookie for `na_id`, in the browser). */
  persist: { get(k: string): string | null; set(k: string, v: string): void; del(k: string): void };
  /** Hears each event the page makes, once, when it happens (an event held for a yes isn't heard again when it goes). */
  on?(e: Omit<WireEvent, "ts" | "sid" | "vid">): void;
};
export type Options = {
  version?: string;
  /** The app's release (`data-release`), sent as the context's `rl`. */
  release?: string;
  /** The app, when the tracker runs in one (React Native): sent as the context's `ap`; without a `release`, the release is its `version+build`. */
  app?: AppContext;
  /** Cookieless mode: events go without consent, but nothing is kept across visits and nobody is identified. */
  cookieless?: boolean;
  /** The browser is driven by a script (`navigator.webdriver`): every batch says so, and the edge files it as a bot. */
  au?: boolean;
  /** What the project switched off in Settings: taken out of every batch as it leaves (config.ts `trim`). */
  off?: string[];
};
/** What the browser knows about the page at a page view: its host, title, HTTP status, language, the ad click id's kind and value. */
export type PageInfo = { host?: string; title?: string; status?: number; language?: string; clickId?: string; clickValue?: string };
type Props = Record<string, unknown>;
type Start = { r?: string; u?: Utm; ck?: string; cv?: string };

const IDLE = 30 * 60 * 1000;
/**
 * The event's texts that come from the page, scrubbed (names the project chose itself, events and props, are its own),
 * with the wire's ceilings (wire-check.ts): a scrubbed text can grow, so it's cut again after, or the edge refuses the batch.
 */
const CEIL: Record<string, number> = { p: 2048, ti: 200, r: 2048, err: 500, es: 500, st: 4096, fi: 200, fl: 100 };
/** What the tracker keeps in the tab, and on the device (only after a yes); `na_q`, when the survey last asked (survey.ts). */
const TAB = ["na_sid", "na_last", "na_ctx", "na_sq", "na_q"], DEVICE = ["na_id", "na_uid", "na_g", "na_q"];
const cut = (s: string | undefined, n: number) => (s ? s.slice(0, n) : undefined);
const clean = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== "")) as T;
const props = (p?: Props, max = 10) => (p ? Object.fromEntries(Object.entries(p).slice(0, max).map(([k, v]) => [k.slice(0, 40), String(v).slice(0, 100)])) : undefined);

export function createTracker(key: string, env: Env, opts: Options = {}) {
  let q: WireEvent[] = [];
  let ctx: WireContext = {};
  let batchSid = "", pv = "", lang: string | undefined, failed = 0;
  /** Events wait here, in memory only, while the answer is open and the line isn't cookieless: no session, nothing on the device. */
  let held: { e: Omit<WireEvent, "sid" | "vid">; start?: Start }[] = [];
  const consented = () => env.consent() === true;
  const holding = () => !opts.cookieless && env.consent() === null;
  const allowed = () => consented() || (!!opts.cookieless && env.consent() !== false);
  const get = (k: string) => env.persist.get(k);

  /** Before consent the visitor is the session; after it, the first-party id, made once. */
  const visitor = (sid: string) => {
    if (!consented()) return sid;
    let v = get("na_id");
    if (!v) { v = env.random(); env.persist.set("na_id", v); }
    return v;
  };
  /** The session: the same one until 30 idle minutes; a new one starts its context afresh. `now`: a held event's own time. */
  const session = (start?: Start, now = env.now()) => {
    let sid = env.store.get("na_sid");
    if (!sid || now - Number(env.store.get("na_last") ?? 0) > IDLE) {
      sid = env.random();
      // A new visit renews the first-party id's 13 months.
      if (consented()) env.persist.set("na_id", visitor(sid));
      env.store.set("na_ctx", JSON.stringify(clean<WireContext>({ ss: now, sr: cut(start?.r, 512), su: start?.u && clean(start.u), ck: start?.ck, cv: cut(start?.cv, 200) })));
      env.store.set("na_sq", "0");
    }
    env.store.set("na_sid", sid);
    env.store.set("na_last", String(now));
    return sid;
  };
  const groups = (): Record<string, string> | undefined => { try { return JSON.parse(get("na_g") ?? "null") ?? undefined; } catch { return undefined; } };
  /** The release: the app's own, else its version and build, when that's a label. */
  const releaseLabel = () => {
    if (opts.release || !opts.app) return opts.release;
    const r = [opts.app.v, opts.app.b].filter(Boolean).join("+");
    return RELEASE_LABEL.test(r) ? r : undefined;
  };
  const context = (): WireContext => clean<WireContext>({
    ...(JSON.parse(env.store.get("na_ctx") ?? "{}") as WireContext), lg: lang, cs: consented() ? "granted" : "none", v: opts.version, rl: releaseLabel(), ap: opts.app, au: opts.au ? 1 : undefined,
    g: consented() ? groups() : undefined,
  });
  /** A no (or Global Privacy Control) forgets: what waits, and every key the tracker keeps in this tab and on the device. */
  const forget = () => { q = []; held = []; wipe(); };
  // Every key from both stores: deleting one that isn't there does nothing.
  const wipe = () => { for (const k of [...TAB, ...DEVICE]) env.store.del(k), env.persist.del(k); };
  /**
   * The yes (or an app turning cookieless) opens the one session the held events go out in, each with the time it
   * happened. Never after a no: both callers forget first.
   */
  const release = () => {
    if (!holding()) for (const x of held.splice(0)) add(x.e, x.start);
  };
  const flush = () => {
    if (env.consent() === false) forget();
    release();
    if (!q.length || !allowed()) return;
    const off = opts.off ?? [], c = trim(ctx, off, true);
    while (q.length) { const e = q.splice(0, MAX_BATCH).map((x) => trim(x, off)).filter(Boolean); if (e.length) env.send(JSON.stringify({ k: key, c, e })); }
  };
  const add = (e: Omit<WireEvent, "ts" | "sid" | "vid">, start?: Start) => {
    // A held event being sent at the yes already has its time, and was heard when it happened.
    const at = (e as WireEvent).ts;
    if (!at) env.on?.(e);
    // After a no nothing is written, in any mode.
    if (env.consent() === false) { forget(); return; }
    if (!at) {
      // A held event keeps its own time and page view; the session and the numbers come at the yes.
      if (holding()) { if (held.length < 200) held.push({ e: { pv, ...e, ts: env.now() }, start }); return; }
      release();
    }
    const sid = session(start, at ?? env.now());
    // A batch is one session's: a new session sends what was queued first.
    if (batchSid && sid !== batchSid) flush();
    batchSid = sid;
    ctx = context();
    // A page view's number is its place in the session, so it is counted here, once the session exists.
    let sq: number | undefined;
    if (e.t === "pageview") { sq = Number(env.store.get("na_sq") ?? 0) + 1; env.store.set("na_sq", String(sq)); }
    const vid = visitor(sid);
    const x: Record<string, unknown> = { ts: env.now(), pv, ...e, sq, sid, vid, di: consented() ? get("na_uid") ?? vid : undefined };
    // Personal data and secrets out of every text the page gave us: paths, titles, links, errors, form and field names.
    for (const k of Object.keys(CEIL)) if (typeof x[k] == "string") x[k] = (k == "p" || k == "r" ? scrubUrl : scrub)(x[k] as string).slice(0, CEIL[k]);
    q.push(clean(x) as WireEvent);
    if (q.length > 200) q = q.slice(-200);
    if (q.length >= MAX_BATCH) flush();
  };
  flush(); // Global Privacy Control is a no from the start: keys left by an earlier visit go now.
  return {
    flush,
    queued: () => q.length,
    /** `u`: the page's utm tags; one the address doesn't have may be null (URLSearchParams' answer). */
    pageview: (p: string, r: string, u: { [K in keyof Utm]?: string | null } | undefined, d: WireEvent["d"], info: PageInfo = {}) => {
      // The visit's context keeps the same scrubbed texts: where it came from, its tags. The event's own path and referrer are scrubbed once, in `add`.
      r = scrubUrl(r);
      const utm = u && Object.values(u).some(Boolean) ? clean(Object.fromEntries(Object.entries(u).map(([k, v]) => [k, v && scrub(v)])) as Utm) : undefined;
      pv = env.random(); failed = 0; lang = info.language;
      add({ t: "pageview", p, pv, h: info.host, ti: cut(info.title, 120), ps: info.status || undefined, r, u: utm, d },
        { r, u: utm, ck: info.clickId, cv: info.clickValue });
    },
    /** The page is left or hidden: time in front, and the deepest point read (0 to 100). */
    leave: (p: string, engagedMs: number, scrollPct: number) => add({ t: "leave", p, ms: Math.max(0, Math.round(engagedMs)), md: Math.max(0, Math.min(100, Math.round(scrollPct))) }),
    /** A click worth counting: outbound, tel, mailto, download, or what the page marked with `data-na-event`; never a number or an address. */
    click: (p: string, name: string, x: { host?: string; ext?: string } = {}) => add({ t: "click", p, n: name.slice(0, 60), th: cut(x.host, 100), fx: cut(x.ext, 10)?.toLowerCase() }),
    /** A form's step; `field` is the field's name or label, never what is in it. */
    form: (p: string, step: FormStep, id: string, field?: string) => add({ t: "form", p, n: step, fi: id.slice(0, 60), fl: cut(field, 100) }),
    vital: (p: string, v: NonNullable<WireEvent["vt"]>) => add({ t: "vital", p, vt: clean(v) }),
    /** A same-origin request that failed (5xx, or no answer: no status); at most 5 a page view. Method and path only. */
    request: (p: string, method: string, url: string, status?: number) => {
      if (failed++ >= 5) return;
      add({ t: "error", ek: "request", p, err: `${method.toUpperCase().slice(0, 10)} ${scrubUrl(url.split(/[?#]/)[0]!).slice(0, 150)} → ${status ?? "network error"}` });
    },
    error: (p: string, message: string, source?: string, stack?: string) => add({ t: "error", p, err: message.slice(0, 200), es: cut(source, 120), st: cut(stack, 4096) }),
    track: (p: string, name: string, pr?: Props, o: { value?: number; currency?: string } = {}) => add({ t: "custom", p, n: name.slice(0, 60), pr: props(pr), gv: o.value, cu: cut(o.currency, 3) }),
    order: (p: string, o: { ref?: string; value?: number; currency?: string }) => add({ t: "order", p, rf: cut(o.ref, 100), gv: o.value, cu: cut(o.currency, 3) }),
    /**
     * The site says who is signed in (only with consent): the user id becomes the distinct id, and the event links the
     * first-party id to it, so the visitor's anonymous history is theirs. Another user id without `reset` first links
     * nothing: two people on one device are never merged.
     */
    identify: (p: string, id: string, up?: Props) => {
      const was = get("na_uid");
      if (!consented() || !id || (was === id && !up)) return;
      const anon = visitor(""), uid = id.slice(0, 200);
      env.persist.set("na_uid", uid);
      add({ t: "identify", p, ai: was && was !== uid ? undefined : anon, pp: props(up, 20) });
    },
    /** The group (company, team, workspace) the person acts for: every later event carries it (only with consent). */
    group: (p: string, type: string, groupKey: string, gp?: Props) => {
      if (!consented() || !type || !groupKey) return;
      const g = groups() ?? {}, gt = type.slice(0, 40);
      if (Object.keys(g).length >= 5 && !(gt in g)) return;
      g[gt] = groupKey.slice(0, 100);
      env.persist.set("na_g", JSON.stringify(g));
      add({ t: "group", p, gt, gk: g[gt], gp: props(gp, 20) });
    },
    setPersonProperties: (p: string, pp: Props) => { if (consented()) add({ t: "set", p, pp: props(pp, 20) }); },
    /**
     * Settings' Cookie identity reached a page that already counted cookieless: the tab's keys and what's queued go
     * (without consent the edge drops them), and later events wait for a yes, as with `data-cookieless="off"`.
     */
    hold: () => { opts.cookieless = false; if (!consented()) { q = []; for (const k of TAB) env.store.del(k); } },
    /** Sign-out: the next person on this device starts with a new first-party id and a new visit, so they are never merged in. */
    reset: () => { flush(); wipe(); },
  };
}
