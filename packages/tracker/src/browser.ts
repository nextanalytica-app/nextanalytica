import { effective, surveyFor, type VendorTags } from "./config";
import { createTracker, type Env, type Options, type PageInfo } from "./core";
import type { ExtHost } from "./ext-entry";
import type { SurveyHost } from "./survey-host";

/** The SHA-384 of x.js, v.js and q.js, baked in by build.mjs (`q` is there only when ee/'s build step made q.js). */
declare const SRI: { x: string; v: string; q: string };
/** Whether this build has the survey's file (build.mjs): false compiles the survey out of t.js. */
declare const QS: boolean;
/** The vendor loader's own host (build.mjs): a block list that catches it leaves t.js and x.js alone. */
declare const VHOST: string;

/**
 * The script a project's website loads: `<script src="https://t.nextanalytica.app/t.js" data-project="sk_…" defer>`.
 * What it sends is DATA-ARCHITECTURE §7.2: page views (also on single-page navigation) with the title and the HTTP
 * status (`PerformanceNavigationTiming.responseStatus`, else the page's own `data-na-status`); leaving a page, with the
 * time it was in front and how far it was read; clicks on outbound links, `tel:` and `mailto:` links (never the number
 * or the address), downloads and anything marked `data-na-event`; forms started, each field reached (its name or
 * label, never its value), sent or abandoned; uncaught errors; Web Vitals (x.js); the website's own `track(name, props)`
 * and `order({ ref, value, currency })`.
 *
 * Consent: `window.nextanalytica.consent(true|false)` from the website's banner; Global Privacy Control means no. Until
 * the answer the tag counts cookieless (the default): it sends without consent but keeps nothing across visits (the
 * visit's session lives in the tab's sessionStorage) and no distinct id. With `data-cookieless="off"` on the line,
 * events wait in memory only until the answer: no cookie, no storage. Settings' identity set to wait (`ck: false`)
 * reaches the page after its first page view has gone (the edge drops that one, it has no consent): the tab's keys go
 * and later events wait in memory the same way. A yes opens the
 * session and sends what waited with its own times; a no drops it and removes every `na_` key from the tab, the device
 * and the cookie. After a yes the visitor gets a random first-party id, `na_id`, in a cookie on the site's own
 * domain (`shop.com` for `www.shop.com`, so the site's hosts share it; the domain itself in `na_d`) and in
 * localStorage, for 13 months from the last visit, and the site may call `identify(userId, props)`,
 * `group(type, key, props)`, `setPersonProperties(props)` and, on sign-out, `reset()` (§7.18). Safari keeps a cookie
 * a script writes for 7 days only; when the site's own server renews it (@nextanalytica/tag/server, which marks it
 * with `na_s`), the script leaves it to the server and doesn't write it again.
 *
 * Domains of one project (`data-domains="shop.io,pay.example"`): after a yes, a link to one of them carries the
 * visitor's id for two minutes (`?_na=<id>~<time>`), and the script on the other side takes it as its own id once it
 * has consent there, and drops it from the address before the page view goes.
 *
 * Remote config (config.ts): the line never changes; at start the script asks the edge for the project's settings
 * (`GET /c?k=`, cached minutes): Visitor identity, Web Vitals' share, goals without code, consent read from the
 * website's banner, and what the owner switched off (outbound clicks, errors, clicks and forms, sources, the website's
 * own events: taken out of every batch as it leaves). The first page view doesn't wait for it: it leaves at once with
 * the line's settings, and the edge applies the project's switches to every batch, that one too. Whenever the config
 * answers it applies to every later batch; until then, the line's attributes alone decide (`data-vitals="all"`). An
 * attribute wins for what it says, unless the config is the more private (`effective`). What
 * only some websites or page views need loads only for them: x.js for goals without code, the banner's consent, the
 * sampled Web Vitals and the events a page with Google Tag Manager or gtag.js already pushes to `dataLayer` (unless
 * Settings switched them off, `dl: false`). When the page alone wants it (a `dataLayer`, a sampled page view), x.js
 * loads alongside `/c`. x.js starts when the config answers or at 3 s without it, with what is known then; a later
 * `dl: false` still stops the dataLayer.
 *
 * Vendor tags (Settings → Tags): v.js, from its own host, loads the standard tags of the vendors switched on (ids only,
 * vendors.ts). With "Wait for the visitor's yes" (the default) it loads only after one yes, the same yes as above, and
 * never under Global Privacy Control; one yes covers every vendor. With "Load right away" it loads when the config
 * settles. Nothing from this script goes to a vendor.
 */
type Props = Record<string, unknown>;
type Api = {
  consent(on: boolean): void;
  track(name: string, props?: Props, o?: { value?: number; currency?: string }): void;
  order(o: { ref?: string; value?: number; currency?: string }): void;
  identify(userId: string, props?: Props): void;
  group(type: string, key: string, props?: Props): void;
  setPersonProperties(props: Props): void;
  reset(): void;
};
declare global { interface Window { nextanalytica?: Api } }

const VERSION = "3.0.0";
const FILES = /\.(pdf|zip|docx?|xlsx?|pptx?|csv|dmg|exe|pkg|mp4|mp3|epub|rar|7z)$/i;
const CLICK_IDS = ["gclid", "gbraid", "wbraid", "msclkid", "dclid", "fbclid", "ttclid", "li_fat_id", "twclid", "srsltid", "oppref"];
/** 13 months, in seconds: the first-party id's cookie, renewed on every visit. */
const KEEP = 34_214_400;
/** How long a link between a project's domains carries the visitor: long enough to load the next page. */
const LINK_MS = 120_000;

/** The page's window with what our sub-script hangs on it; one name for it keeps the bundle small. */
type Win = Window & typeof globalThis & { __na?: boolean; __naExt?: (h: ExtHost) => () => void; __naV?: (v: VendorTags) => unknown; __naQ?: (h: SurveyHost) => void; dataLayer?: unknown };

(() => {
  const w = window as Win;
  const s = document.currentScript as HTMLScriptElement | null;
  const key = s?.dataset.project;
  if (!key || w.__na) return;
  w.__na = true;
  const endpoint = `${new URL("/e", s!.src)}`, own = new URL(s!.src);
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  const d = s!.dataset;
  let consent: boolean | null = nav.globalPrivacyControl ? false : d.consent === "granted" ? true : null;
  // Until the config answers, the line's attributes alone: the first page view leaves with them (the edge applies the
  // project's switches to it). `begun`: x.js's start is decided.
  let eff = effective(d, {}), begun = false, told = false, onView: (() => void) | undefined, xp: Promise<void> | undefined, qp: Promise<void> | undefined;
  // The page's events until the config answers, so a conversion made before it (a thank-you page's first page view, an
  // order sent at load) still asks once the config says the survey is on; 0 once it has answered.
  let pend: Parameters<NonNullable<Env["on"]>>[0][] | 0 = [];
  // Calls a page made before this script ran (the npm package's stand-in keeps them in `__q`). A consent among them is
  // the visitor's answer already (a banner that remembers it), so it counts before the first page view; the rest go
  // once the API below is in place, in order.
  const early = (w.nextanalytica as { __q?: [keyof Api, unknown[]][] } | undefined)?.__q?.splice(0) ?? [];
  for (const [m, a] of early) if (m == "consent") { told = true; consent = a[0] as boolean; }
  const o: Options = { version: VERSION, release: d.release?.trim().slice(0, 80), cookieless: eff.ck, au: nav.webdriver };
  // Our other file loads by its content: an immutable name made from the SHA-384 this build baked in, and the browser
  // runs it only if it hashes to it.
  const load = (sri: string, then: () => void, base: string = s!.src) => {
    const tag = document.createElement("script");
    tag.src = `${new URL(`/a/${sri.slice(7, 39).replace(/\//g, "_").replace(/\+/g, "-")}.js`, base)}`;
    tag.integrity = sri; tag.crossOrigin = "anonymous"; tag.onload = then; document.head.appendChild(tag);
  };
  const safe = (f: () => Storage) => { try { const st = f(); return { get: (k: string) => st.getItem(k), set: (k: string, v: string) => st.setItem(k, v), del: (k: string) => st.removeItem(k) }; } catch { const m = new Map<string, string>(); return { get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => void m.set(k, v), del: (k: string) => void m.delete(k) }; } };
  const ls = safe(() => localStorage), tab = safe(() => sessionStorage);
  // The first-party id is also a cookie on the site's own domain (core.ts writes it only after a yes).
  const read = (k: string) => new RegExp(`(?:^|; )${k}=([^;]*)`).exec(document.cookie)?.[1] || null;
  let dom: string | undefined;
  /**
   * The site's own domain, `shop.com` for `www.shop.com`: the shortest one the browser takes a cookie on (it refuses
   * public ones, `co.uk`, `github.io`), found once, when the first cookie is written. None for an IP or `localhost`.
   */
  const site = () => {
    if (dom !== undefined) return dom;
    const h = location.hostname, parts = h.split(".");
    dom = "";
    if (parts.length > 1 && !/^[\d.]+$|:/.test(h)) for (let i = 2; i <= parts.length && !dom; i++) {
      const c = parts.slice(-i).join(".");
      document.cookie = `na_t=1;path=/;domain=${c}`;
      if (read("na_t")) { document.cookie = `na_t=;path=/;max-age=0;domain=${c}`; dom = c; }
    }
    return dom;
  };
  const put = (k: string, v: string, age: number) => {
    document.cookie = `${k}=${v};max-age=${age};path=/;samesite=lax${site() ? `;domain=${dom}` : ""}${location.protocol == "https:" ? ";secure" : ""}`;
  };
  const cookie = (v: string) => {
    document.cookie = "na_id=;max-age=0;path=/"; // a copy kept on this host only, by an earlier version, goes
    if (read("na_s") && read("na_id") === v) return; // the site's server renews it, for its full time in Safari too
    put("na_id", v, KEEP);
    if (site()) put("na_d", dom!, KEEP);
  };
  // The visitor a link from another of the project's domains carried: taken off the address before anything is sent,
  // kept in memory only (nothing is stored before a yes), used as the id if this page gets a yes.
  let carried: string | null = null;
  const q0 = new URLSearchParams(location.search), na = q0.get("_na");
  if (na !== null) {
    q0.delete("_na");
    const rest = q0.toString();
    history.replaceState(history.state, "", `${location.pathname}${rest ? `?${rest}` : ""}${location.hash}`);
    const m = /^([\w-]{6,64})~([0-9a-z]{1,12})$/.exec(na);
    if (m && Math.abs(Date.now() - parseInt(m[2]!, 36)) < LINK_MS) carried = m[1]!;
  }
  const linked = (d.domains ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  const under = (h: string, root: string) => h === root || h.endsWith(`.${root}`);
  /** After a yes, a link to another of the project's domains takes the visitor's id along, with the time. */
  const decorate = (a: HTMLAnchorElement) => {
    if (consent !== true || !linked.length) return;
    try {
      const u = new URL(a.href), h = u.hostname;
      if (!/^https?:$/.test(u.protocol) || h === location.hostname || (site() && under(h, dom!)) || !linked.some((l) => under(h, l))) return;
      const id = read("na_id") ?? ls.get("na_id");
      if (!id) return;
      u.searchParams.set("_na", `${id}~${Date.now().toString(36)}`);
      a.href = u.toString();
    } catch { /* not a link we can read */ }
  };
  const t = createTracker(key, {
    now: () => Date.now(),
    random: () => crypto.randomUUID?.() ?? Math.random().toString(36).slice(2),
    consent: () => consent,
    store: tab,
    persist: {
      // the cookie first: it is the one the site's hosts share; a carried visitor wins over both
      get: (k) => (k == "na_id" ? carried ?? read("na_id") ?? ls.get(k) : ls.get(k)),
      set: (k, v) => { ls.set(k, v); if (k == "na_id") { if (v === carried) carried = null; cookie(v); } },
      del: (k) => {
        ls.del(k);
        if (k != "na_id") return;
        carried = null;
        // only cookies a yes made earlier: a no never writes one, not even the probe for the domain
        if (read("na_id") || read("na_d") || read("na_s")) { document.cookie = "na_id=;max-age=0;path=/"; for (const c of ["na_id", "na_d", "na_s"]) put(c, "", 0); }
      },
    },
    send: (body) => { if (!nav.sendBeacon?.(endpoint, body)) void fetch(endpoint, { method: "POST", body, keepalive: true, mode: "no-cors" }); },
    on: (e) => { if (pend) pend.length < 99 && pend.push(e); else ask(e); },
  }, o);
  // The post-conversion survey: a conversion the project counts (config `sv`) loads q.js, once a page, which decides
  // whether to ask; its answer is a heard_from event with the conversion's key and an order's reference.
  const ask = (e: Parameters<NonNullable<Env["on"]>>[0]) => {
    const k = QS && surveyFor(eff.sv, e);
    if (k) void (qp ||= new Promise<void>((r) => load(SRI.q, r))).then(() => w.__naQ?.({ k, r: e.rf, c: () => consent, s: (p) => t.track(path(), "heard_from", p) }));
  };
  const path = () => location.pathname;
  const device = (): "desktop" | "mobile" | "tablet" => (matchMedia("(pointer:coarse)").matches ? (Math.min(screen.width, screen.height) >= 600 ? "tablet" : "mobile") : "desktop");
  const marked = () => Number(document.querySelector("[data-na-status]")?.getAttribute("data-na-status"));

  // Forms: started, each field reached once, sent, or abandoned on the field last reached.
  const started = new Set<HTMLFormElement>(), sentForms = new WeakSet<HTMLFormElement>(), reached = new Map<HTMLFormElement, Set<string>>(), last = new Map<HTMLFormElement, string>();
  // Never the form's action: an address may carry a token.
  const formId = (f: HTMLFormElement) => f.id || f.getAttribute("name") || "form";
  const fieldOf = (el: HTMLInputElement) => (el.name || el.labels?.[0]?.textContent?.trim() || el.getAttribute("aria-label") || el.id || "").slice(0, 100);
  const abandonForms = () => { for (const f of started) if (!sentForms.has(f) && f.isConnected) t.form(path(), "abandon", formId(f), last.get(f)); started.clear(); reached.clear(); };

  // How long the page is in front, and how far it was read; sent when it's left or hidden.
  let shown = document.visibilityState === "visible" ? Date.now() : 0, engaged = 0, deepest = 0, leftFor = "", first = true;
  const leave = () => {
    if (shown) { engaged += Date.now() - shown; shown = 0; }
    if (leftFor && engaged > 0) t.leave(leftFor, engaged, deepest);
    engaged = 0;
  };
  const view = () => {
    leave();
    if (!first) abandonForms();
    leftFor = path(); deepest = 0; shown = document.visibilityState === "visible" ? Date.now() : 0;
    const q = new URLSearchParams(location.search);
    const n = first ? (performance.getEntriesByType?.("navigation")[0] as (PerformanceNavigationTiming & { responseStatus?: number }) | undefined) : undefined;
    const ck = CLICK_IDS.find((c) => q.has(c));
    const info: PageInfo = { host: location.hostname, title: document.title, status: n?.responseStatus || marked(), language: nav.language, clickId: ck, clickValue: ck && q.get(ck)! };
    first = false;
    const ref = document.referrer;
    t.pageview(path(), ref && !ref.startsWith(location.origin) ? ref.split(/[?#]/)[0]!.slice(0, 500) : "",
      { s: q.get("utm_source"), m: q.get("utm_medium"), c: q.get("utm_campaign"), ct: q.get("utm_content"), tm: q.get("utm_term") }, device(), info);
    onView?.();
  };
  view();
  t.flush();
  for (const m of ["pushState", "replaceState"] as const) {
    const orig = history[m];
    history[m] = function (this: History, ...a: Parameters<History["pushState"]>) { const before = path(); const r = orig.apply(this, a); if (path() !== before) view(); return r; };
  }
  addEventListener("popstate", view);

  // before the browser follows a link (a press, a key, a click), so even a link opened in a new tab carries the visitor
  for (const k of ["pointerdown", "keydown", "click"]) addEventListener(k, (e) => {
    const a = (e.target as Element | null)?.closest?.("a[href]");
    if (a) decorate(a as HTMLAnchorElement);
  }, true);
  addEventListener("click", (e) => {
    const el = e.target as Element | null;
    const marked = el?.closest?.("[data-na-event]");
    if (marked) { t.click(path(), marked.getAttribute("data-na-event")!); return; }
    const a = el?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!a) return;
    try {
      const u = new URL(a.href);
      // A tel: or mailto: link counts by its kind; the number and the address never leave the page.
      if (/^(tel|mailto):$/.test(u.protocol)) t.click(path(), u.protocol.slice(0, -1));
      else if (FILES.test(u.pathname)) t.click(path(), "download", { ext: u.pathname.split(".").pop() });
      else if (u.hostname !== location.hostname && /^https?:$/.test(u.protocol)) t.click(path(), "outbound", { host: u.hostname });
    } catch { /* not a URL */ }
  }, { capture: true, passive: true });
  addEventListener("scroll", () => {
    const h = document.documentElement;
    deepest = Math.max(deepest, Math.min(100, ((scrollY + innerHeight) / Math.max(h.scrollHeight, 1)) * 100));
  }, { passive: true });
  addEventListener("focusin", (e) => {
    const el = e.target as HTMLInputElement, f = el?.closest?.("form") as HTMLFormElement | null;
    if (!f) return;
    if (!started.has(f)) { started.add(f); reached.set(f, new Set()); t.form(path(), "start", formId(f)); }
    const name = el.form && !/^(hidden|submit|button|reset|image)$/.test(el.type) ? fieldOf(el) : "";
    if (name && !reached.get(f)!.has(name)) { reached.get(f)!.add(name); last.set(f, name); t.form(path(), "field", formId(f), name); }
  });
  addEventListener("submit", (e) => { const f = e.target as HTMLFormElement; sentForms.add(f); t.form(path(), "submit", formId(f)); }, { capture: true });
  addEventListener("error", (e) => { const ev = e as ErrorEvent; t.error(path(), String(ev.message || "error"), ev.filename ? `${new URL(ev.filename, location.href).pathname}:${ev.lineno}:${ev.colno}` : undefined); });
  addEventListener("unhandledrejection", (e) => t.error(path(), String((e as PromiseRejectionEvent).reason?.message ?? "unhandled rejection")));

  // Failed requests of the app itself (5xx, or no answer): its own origin and the project's other domains, never the
  // tag's own requests to the edge. Method, path and status only; the app's promise and response go on untouched.
  // None while the page is hiding: the browser cancels what's in flight when a visitor leaves, and the server is fine.
  let hiding = false;
  const fail = (m: string, u: string, status?: number) => {
    if (hiding) return;
    try {
      const x = new URL(u, document.baseURI);
      if (x.origin === own.origin && (own.origin !== location.origin || /^\/[ec]$/.test(x.pathname))) return;
      if (x.origin === location.origin || linked.some((l) => under(x.hostname, l))) t.request(path(), m, x.pathname, status);
    } catch { /* not a URL */ }
  };
  const wrapped = w.fetch;
  // Never throws into the app: whatever can't be read leaves the call exactly as the browser made it.
  if (wrapped) w.fetch = function (this: unknown, ...a: Parameters<typeof fetch>) {
    const p = wrapped.apply(this, a);
    try {
      const r = a[0], m = a[1]?.method ?? (r instanceof Request ? r.method : "GET"), u = r instanceof Request ? r.url : typeof r == "string" || r instanceof URL ? String(r) : "";
      if (!u) return p; // nothing we can read: the browser answers as it would without us
      return p.then((x) => { try { if (x.status >= 500) fail(m, u, x.status); } catch { /* ours */ } return x; }, (e) => { try { if (e?.name !== "AbortError") fail(m, u); } catch { /* ours */ } throw e; });
    } catch { return p; }
  };
  const open = XMLHttpRequest.prototype.open, calls = new WeakMap<XMLHttpRequest, { m: string; u: string; a?: boolean }>();
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, m: string, u: string | URL, ...rest: unknown[]) {
    if (!calls.has(this)) {
      this.addEventListener("abort", () => { const c = calls.get(this); if (c) c.a = true; });
      this.addEventListener("loadend", () => { const c = calls.get(this); if (c && !c.a && (this.status >= 500 || !this.status)) fail(c.m, c.u, this.status || undefined); });
    }
    calls.set(this, { m: String(m), u: String(u) });
    return (open as (...a: unknown[]) => void).call(this, m, u, ...rest);
  } as typeof open;

  // Web Vitals, on the project's share of page views (one in ten unless it says otherwise, all with
  // data-vitals="all"), are measured by x.js.
  const vitals = Math.random() * 100;
  setInterval(t.flush, 5000);
  addEventListener("visibilitychange", () => {
    if ((hiding = document.visibilityState === "hidden")) { leave(); leftFor = ""; t.flush(); }
    else { shown = Date.now(); leftFor = path(); }
  });
  addEventListener("pagehide", () => { hiding = true; abandonForms(); t.flush(); });
  addEventListener("pageshow", () => { hiding = false; });
  // A no also makes the tracker forget what it keeps in this tab and on the device, which its flush does for a no.
  const setConsent = (on: boolean) => { consent = on; t.flush(); vendors(); };
  // Vendor tags: once per page, once the config has said which and, when they wait, after a yes (never under GPC). From the
  // loader's own host when t.js comes from ours; from t.js's host otherwise (a local or test build).
  let vended = false;
  const vendors = () => {
    const v = eff.vd;
    if (vended || !v || (v.w && (consent !== true || nav.globalPrivacyControl))) return;
    vended = true;
    load(SRI.v, () => { w.__naV?.(v); }, /(^|\.)nextanalytica\.app$/.test(own.hostname) ? VHOST : s!.src);
  };
  // x.js, asked for once: at start when the page alone wants it (a dataLayer, a sampled page view), so it loads
  // alongside /c; else when it starts.
  const ext = () => (xp ||= new Promise<void>((r) => load(SRI.x, r)));
  const dl = () => Array.isArray(w.dataLayer) && !eff.off.includes("dl");
  if (vitals < eff.vt || dl()) void ext();
  // What only some websites or page views need lives in x.js: goals without code, consent from the banner, Web Vitals
  // on the sampled page views and the page's dataLayer. It starts once, when the config answers or at 3 s without it,
  // with what is known then; a config that answers later still stops the dataLayer (`dl` is read for each entry). What
  // the banner says counts only within the rules: a yes grants, a no takes back a yes, never under Global Privacy
  // Control and never over what the website told the script itself.
  const start = () => {
    if (begun) return;
    begun = true;
    const v = vitals < eff.vt;
    if (eff.g.length || eff.cmp || v || dl()) void ext().then(() => { onView = w.__naExt?.({ e: eff, v, dl, path,
      track: (n, p, x) => t.track(path(), n, p, x), order: (x) => t.order(path(), x), vitals: (m) => { t.vital(path(), m); t.flush(); },
      consent: (on) => { if (!told && !nav.globalPrivacyControl && (on || consent)) setConsent(on); } }); });
  };
  // The config: data only, checked field by field (config.ts); a failure leaves the line's attributes in charge. It
  // applies whenever it answers, to every later batch: the switches, and Settings' Cookie identity.
  const settle = (c: unknown) => {
    eff = effective(d, c); o.off = eff.off;
    if (pend) { const a = pend; pend = 0; a.forEach(ask); }
    if (!eff.ck) t.hold();
    start();
    vendors();
  };
  // No cookies go (a cross-origin request carries none), nor the page's path: only the key and, as any such request, the origin.
  void fetch(`${new URL("/c", s!.src)}?k=${key}`).then((r) => r.text()).then((x) => (x.length > 8192 ? 0 : JSON.parse(x))).catch(() => 0).then(settle);
  setTimeout(start, 3000);
  w.nextanalytica = {
    consent: (on) => { told = true; setConsent(on); },
    track: (name, props, o) => t.track(path(), name, props, o),
    order: (o) => t.order(path(), o),
    identify: (id, props) => t.identify(path(), id, props),
    group: (type, k, props) => t.group(path(), type, k, props),
    setPersonProperties: (props) => t.setPersonProperties(path(), props),
    reset: () => t.reset(),
  };
  for (const [m, a] of early) if (m != "consent") (w.nextanalytica[m] as (...x: unknown[]) => void)?.(...a);
})();
