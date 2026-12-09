import { VENDOR_IDS, type VendorKey, type VendorTags } from "./config";

/**
 * The vendor loader (dist/v.js): the standard base tag of each vendor an owner or admin switched on in Settings → Tags,
 * loaded by t.js only then, by its SHA-384, from its own host (so a block list that catches it leaves t.js alone).
 *
 * Each template is the vendor's own base snippet from its developer docs, with the checked id put in. Nothing goes to a
 * vendor from us: no events, no ids, no visitor data. The id is the only input, checked again here against its format,
 * and every address loaded is a fixed one below. Nothing is called beyond what the vendor's base snippet calls.
 *
 * A tag already on the page (pasted by hand, or through Google Tag Manager before this ran) is left alone, so nothing
 * is counted twice. A vendor script that fails or throws stays its own problem: the page and t.js go on.
 */
export const VENDOR_SRC = {
  gtag: "https://www.googletagmanager.com/gtag/js?id=",
  fb: "https://connect.facebook.net/en_US/fbevents.js",
} as const;

type Fn = ((...a: unknown[]) => void) & Record<string, unknown>;
type W = { document: Document; dataLayer?: unknown[]; gtag?: Fn; fbq?: Fn; _fbq?: Fn };

/** What happened to each vendor: loaded by us, or already on the page and left alone. */
export type VendorResult = Partial<Record<VendorKey, "loaded" | "present">>;

/** Adds a script from a fixed address, async, as the vendors' own snippets do. */
function add(w: W, src: string) {
  const t = w.document.createElement("script");
  t.async = true; t.src = src;
  w.document.head.appendChild(t);
}

/** Whether the page already has a Google tag for this id: a `config` command in dataLayer, or gtag.js loaded with it. */
function gtagHas(w: W, id: string): boolean {
  const dl = Array.isArray(w.dataLayer) ? w.dataLayer : [];
  if (dl.some((a) => a && (a as { 0?: unknown })[0] === "config" && (a as { 1?: unknown })[1] === id)) return true;
  return !!w.document.querySelector(`script[src*="googletagmanager.com/gtag/js?id=${id}"]`);
}

/** Whether the page's Meta pixel already has this id: an `init` in its queue, or in its state once fbevents.js ran. */
function fbHas(w: W, id: string): boolean {
  const f = w.fbq;
  if (!f) return false;
  const q = Array.isArray(f.queue) ? (f.queue as ArrayLike<unknown>[]) : [];
  if (q.some((a) => a[0] === "init" && String(a[1]) === id)) return true;
  try {
    const st = typeof f.getState == "function" ? (f.getState as () => { pixels?: { id?: string }[] })() : undefined;
    return !!st?.pixels?.some((p) => String(p.id) === id);
  } catch { return false; }
}

/** Google's gtag.js base snippet (GA4 and Google Ads share it: one gtag.js, one `config` per id). */
function gtag(w: W, ids: string[], r: VendorResult, keys: VendorKey[]) {
  const todo = ids.filter((id, i) => { const has = gtagHas(w, id); if (has) r[keys[i]!] = "present"; return !has; });
  if (!todo.length) return;
  const loaded = !!w.document.querySelector('script[src*="googletagmanager.com/gtag/js"]');
  w.dataLayer = w.dataLayer || [];
  const dl = w.dataLayer;
  // gtag.js reads Arguments objects from dataLayer, exactly as Google's snippet pushes them.
  // eslint-disable-next-line prefer-rest-params
  const g: Fn = w.gtag || (w.gtag = function () { dl.push(arguments); } as unknown as Fn);
  if (!loaded) { add(w, VENDOR_SRC.gtag + encodeURIComponent(todo[0]!)); g("js", new Date()); }
  for (const id of todo) { g("config", id); r[keys[ids.indexOf(id)]!] = "loaded"; }
}

/** Meta's pixel base snippet: `init` with the id, and its standard PageView. */
function meta(w: W, id: string, r: VendorResult) {
  if (fbHas(w, id)) { r.fb = "present"; return; }
  const had = !!w.fbq;
  if (!had) {
    const n: Fn = function (...a: unknown[]) {
      if (n.callMethod) (n.callMethod as (...x: unknown[]) => void).apply(n, a);
      else (n.queue as unknown[]).push(a);
    } as Fn;
    w.fbq = n;
    if (!w._fbq) w._fbq = n;
    n.push = n; n.loaded = true; n.version = "2.0"; n.queue = [];
    add(w, VENDOR_SRC.fb);
  }
  w.fbq!("init", id);
  // On a page whose own pixel is there already, PageView goes to ours only, so the other pixel isn't counted twice.
  if (had) w.fbq!("trackSingle", id, "PageView"); else w.fbq!("track", "PageView");
  r.fb = "loaded";
}

/** Loads each switched-on vendor whose id passes its format; every other input is ignored. */
export function startVendors(v: VendorTags, w: W): VendorResult {
  const r: VendorResult = {}, ok = (k: VendorKey) => typeof v[k] == "string" && VENDOR_IDS[k].test(v[k]!) ? v[k] : undefined;
  const ga = ok("ga"), aw = ok("aw"), fb = ok("fb");
  const g: [VendorKey, string][] = ([["ga", ga], ["aw", aw]] as [VendorKey, string | undefined][]).filter((x): x is [VendorKey, string] => !!x[1]);
  // One vendor failing never stops the next.
  if (g.length) try { gtag(w, g.map((x) => x[1]), r, g.map((x) => x[0])); } catch { /* Google's own problem */ }
  if (fb) try { meta(w, fb, r); } catch { /* Meta's own problem */ }
  return r;
}

if (typeof window != "undefined") (window as unknown as { __naV: (v: VendorTags) => VendorResult | undefined }).__naV = (v) => {
  try { return startVendors(v, window as unknown as W); } catch { return undefined; }
};
