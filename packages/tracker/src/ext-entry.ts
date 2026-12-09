import { bannerConsent, clickGoals, CONFIG_LIMITS, excluded, goalOk, type Effective, type Goal } from "./config";
import { watchDataLayer } from "./datalayer";

/**
 * The script's extension (dist/x.js): what only some websites or some page views need, loaded by t.js only then,
 * so the script every page loads stays as small as it was. It is our own
 * static file next to t.js; the config only says whether it's wanted, never what to load.
 *
 * - Goals without code: each checked (`goalOk`, the edge's rules) and dropped if malformed; a page goal on every page
 *   view whose path matches, a click goal on a click inside what its selector names, never on a field. t.js sends a
 *   goal reached as a custom event of its name.
 * - Web Vitals (on the page views t.js sampled): LCP, FCP, CLS, INP and TTFB, sent once when the page first hides.
 * - Consent from the website's banner: read now, every 2 s and on Cookiebot's and OneTrust's events; t.js decides what a
 *   yes or a no may change.
 * - Events the website already pushes to Google's dataLayer (GTM, gtag.js), when the page has one and the project
 *   didn't switch them off: what's there, then every later push, as custom events and orders (datalayer.ts says what
 *   is taken and what never is).
 */
export type ExtHost = {
  e: Pick<Effective, "g" | "cmp">;
  /** This page view is in the vitals' sample. */
  v: boolean;
  /** Read the page's dataLayer: asked at start and again for each entry, so a config that arrives later stops it. */
  dl?: () => boolean;
  path(): string;
  /** A custom event: a goal reached (its name) or a dataLayer event. */
  track(name: string, props: Record<string, unknown> | undefined, o: { value?: number; currency?: string }): void;
  order(o: { ref?: string; value?: number; currency?: string }): void;
  vitals(v: { lcp?: number; fcp?: number; cls?: number; inp?: number; ttfb?: number }): void;
  /** What the banner said; t.js applies it only within its rules (never under GPC or over the project's own call). */
  consent(on: boolean): void;
};
type Entry = PerformanceEntry & { value: number; hadRecentInput?: boolean; interactionId?: number };

export function startExt(h: ExtHost, w: Window & typeof globalThis = window): () => void {
  const goals: Goal[] = h.e.g.slice(0, CONFIG_LIMITS.goals).filter(goalOk);
  const reach = (g: Goal) => h.track(g.n, undefined, { value: g.v, currency: g.c });
  const view = () => {
    for (const g of goals) if (g.u && excluded(h.path(), [g.u])) reach(g);
  };
  if (goals.some((g) => g.s)) w.addEventListener("click", (e) => clickGoals(e.target as Element | null, goals).forEach(reach), { capture: true, passive: true });
  if (h.e.cmp) {
    const banner = () => { const v = bannerConsent(w as never); if (v !== undefined) h.consent(v); };
    banner();
    w.setInterval(banner, 2000);
    for (const ev of ["CookiebotOnConsentReady", "OneTrustGroupsUpdated"]) w.addEventListener(ev, banner);
  }
  if (h.v) {
    const vt: Parameters<ExtHost["vitals"]>[0] = {}, R = Math.round;
    const watch = (type: string, f: (e: Entry) => void) => { try { new w.PerformanceObserver((l) => l.getEntries().forEach((x) => f(x as Entry))).observe({ type, buffered: true } as PerformanceObserverInit); } catch { /* not supported */ } };
    watch("largest-contentful-paint", (e) => { vt.lcp = R(e.startTime); });
    watch("paint", (e) => { if (e.name === "first-contentful-paint") vt.fcp = R(e.startTime); });
    watch("layout-shift", (e) => { if (!e.hadRecentInput) vt.cls = R(((vt.cls ?? 0) + e.value) * 1000) / 1000; });
    watch("event", (e) => { if (e.interactionId) vt.inp = Math.max(vt.inp ?? 0, R(e.duration)); });
    const n = w.performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (n) vt.ttfb = R(n.responseStart);
    let sent = false;
    w.addEventListener("visibilitychange", () => {
      if (w.document.visibilityState === "hidden" && !sent && Object.keys(vt).length) { sent = true; h.vitals(vt); }
    });
  }
  if (h.dl?.()) watchDataLayer(w as never, (e) => h.dl!() && ("order" in e ? h.order(e.order) : h.track(e.name, e.props, e.o)));
  view();
  // t.js calls this on every later page view (single-page navigation).
  return view;
}
// Anything that goes wrong in here stays here: the page and t.js go on.
if (typeof window != "undefined") (window as unknown as { __naExt: (h: ExtHost) => (() => void) | undefined }).__naExt = (h) => { try { return startExt(h); } catch { return undefined; } };
