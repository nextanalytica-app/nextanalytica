import { CONFIG_LIMITS, CURRENCY } from "./config";
import { scrub } from "./scrub";

/**
 * Events a website already pushes to Google's `window.dataLayer` (Google Tag Manager, gtag.js), read by x.js, so a site
 * with GTM markup gets its purchases, sign-ups and leads without a new tag. Both shapes: GTM's objects
 * (`{ event: "purchase", ecommerce: { … } }`, the fields in `ecommerce` or at the top) and gtag's `arguments`
 * (`["event", "sign_up", { method: "Google" }]`); gtag's other commands (consent, config, set, js) are not events.
 *
 * Names: a letter, then letters, digits and `_`, at most 40 (GTM's own `gtm.js`, `gtm.dom`, `gtm.click`… have a dot and
 * never pass); `page_view` and anything starting with `gtm` are left out (t.js counts page views itself).
 *
 * Only what we choose leaves the page, never the rest of the push: `purchase` is an order (its `transaction_id`, value
 * and currency); any other event its name, how many items, the sign-in `method`, value and currency. Never `user_data`,
 * an email, a phone, an address or any other parameter; every text is scrubbed, a currency is three capitals.
 */
export type DlEvent =
  | { order: { ref?: string; value?: number; currency?: string } }
  | { name: string; props?: Record<string, unknown>; o: { value?: number; currency?: string } };

const NAME = /^[a-z][a-z0-9_]{0,39}$/i;
/** At most this many events from one page load, so a page that pushes in a loop can't flood the batch. */
const MAX = 100;

const num = (v: unknown) => {
  const n = typeof v == "number" ? v : typeof v == "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= CONFIG_LIMITS.value ? n : undefined;
};
const text = (v: unknown, max: number) => (typeof v == "string" || typeof v == "number" ? scrub(String(v)).slice(0, max) || undefined : undefined);

/** One dataLayer entry as an event of ours, or undefined for anything that isn't one we take. */
export function readEntry(x: unknown): DlEvent | undefined {
  if (!x || typeof x != "object") return;
  const a = x as Record<string | number, unknown>;
  // gtag's `arguments` (array-like, not an array) or an array pushed by hand: ["event", name, params]
  const gtag = typeof a.length == "number";
  const name = gtag ? (a[0] === "event" ? a[1] : undefined) : a.event;
  if (typeof name != "string" || !NAME.test(name) || /^(page_view$|gtm)/i.test(name)) return;
  const top = (gtag ? a[2] : a) as Record<string, unknown> | undefined;
  const ec = top && typeof top.ecommerce == "object" ? (top.ecommerce as Record<string, unknown> | null) : undefined;
  const f = (k: string) => ec?.[k] ?? top?.[k];
  const cur = typeof f("currency") == "string" && CURRENCY.test(f("currency") as string) ? (f("currency") as string) : undefined;
  const o = { value: num(f("value")), currency: cur };
  if (name === "purchase") return { order: { ref: text(f("transaction_id"), 100), ...o } };
  const items = f("items"), method = text(f("method"), 40);
  const props: Record<string, unknown> = {};
  if (Array.isArray(items)) props.items = items.length;
  if (method) props.method = method;
  return { name, props: Object.keys(props).length ? props : undefined, o };
}

type Arr = unknown[] & { push: (...a: unknown[]) => number };

/**
 * Reads `w.dataLayer` by index: what's there already, once, then every later push (our wrapper calls the page's push
 * first, then reads), and every second as well, for a push GTM replaced or an array the page swapped (a new array is
 * read from its start). Each entry is read once. Nothing here throws into the page.
 */
export function watchDataLayer(w: { dataLayer?: unknown; setInterval(f: () => void, ms: number): unknown }, on: (e: DlEvent) => void): () => void {
  let arr: Arr | undefined, i = 0, sent = 0, ours: Arr["push"] | undefined;
  const scan = () => {
    try {
      const dl = w.dataLayer as Arr;
      if (!Array.isArray(dl)) return;
      if (dl !== arr) { arr = dl; i = 0; }
      if (dl.push !== ours) {
        const orig = dl.push;
        ours = dl.push = function (this: unknown, ...a: unknown[]) { const r = orig.apply(this, a); scan(); return r; };
      }
      while (i < dl.length) {
        const e = readEntry(dl[i++]);
        if (e && sent < MAX) { sent++; on(e); }
      }
    } catch { /* a page's dataLayer we can't read says nothing */ }
  };
  scan();
  w.setInterval(scan, 1000);
  return scan;
}
