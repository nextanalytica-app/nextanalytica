/**
 * The tracker's remote config: what the project's owner switched on in Settings → Tracking, fetched by the script from
 * the edge (`GET /c?k=sk_…`), so the line pasted once never changes.
 *
 * Data only: booleans, numbers, short strings, page rules and CSS selectors from a narrow grammar. Nothing in it is ever
 * run, inserted into the page or used as an address to load: the script compares paths, matches selectors with
 * `closest` and reads numbers. Every field is checked in the browser (here, without zod: the script stays small) and on
 * the edge (config-check.ts, zod); a field that fails is dropped and its feature stays as the line says.
 *
 * A key never changes its meaning: a later meaning is a new key, so an older script reading a newer config only ever
 * misses what it doesn't know.
 */
export type TrackerConfig = {
  /**
   * Cookieless counting allowed (Visitor identity: Cookieless). false (Cookie): the edge drops every browser batch
   * without consent, the page's first page view too (it leaves before this config arrives), and from its arrival the
   * script forgets the tab's keys and holds later events until a yes.
   */
  ck?: boolean;
  /** Web Vitals: the percent of page views measured, 0–100; absent, one in ten. */
  vt?: number;
  /** Retired, never reused: site search's URL parameters. The edge still checks and serves it; the tag never reads it. */
  sq?: string[];
  /** Goals without code (checked one by one where they're used, ext-entry.ts). */
  g?: Goal[];
  /** Read consent from the website's cookie banner (Google Consent Mode v2, Cookiebot, OneTrust). */
  cmp?: boolean;
  /*
   * What the owner switched off in Settings; absent or true, on, as the script always did. false: off.
   * ob outbound clicks, er JavaScript errors and failed requests (errors of kind `request`), cl clicks and forms, cp
   * where visits came from (referrer, utm tags, ad click ids), ce the website's own track() events. dl: events read
   * from Google's dataLayer (GTM, gtag.js; they are custom events and orders, so `ce: false` takes them out as well).
   * nr (failed network requests, before they were errors) and fz (rage and dead clicks) are retired, never reused:
   * the edge still checks and serves them, the tag never reads them.
   */
  ob?: boolean; er?: boolean; cl?: boolean; cp?: boolean; ce?: boolean; dl?: boolean;
  /** Retired, never reused (see above). */
  nr?: boolean; fz?: boolean;
  /** Vendor tags (Settings → Tags): which standard vendor tags v.js loads, by id only, and whether they wait for a yes. */
  vd?: VendorTags;
  /**
   * The post-conversion survey, when the project turned it on: the conversions that ask "How did you hear about us?",
   * as `[trigger, conversion key]` pairs (`surveyFor`). A trigger is `o` an order, `e:<name>` a custom event or a click
   * of that name, `f:<form id>` a form sent, `u:<path>` a page view (a trailing * a prefix). Absent: the survey is off.
   */
  sv?: [string, string][];
};
/**
 * Vendor tags: ids only, each checked against its vendor's format. The script addresses live in vendors.ts, never in
 * the config. `w`: wait for the visitor's yes before any of them loads; anything but exactly false means wait.
 * ga Google Analytics 4 (G-…), aw Google Ads (AW-…), fb Meta Pixel (digits).
 */
export type VendorTags = { w?: boolean; ga?: string; aw?: string; fb?: string };
/** Each vendor's id format: nothing that could carry a path, a quote or a script. */
export const VENDOR_IDS = { ga: /^G-[A-Z0-9]{4,15}$/, aw: /^AW-\d{6,15}$/, fb: /^\d{6,20}$/ } as const;
export type VendorKey = keyof typeof VENDOR_IDS;

/** The vendor tags as the browser takes them: the well-formed ids, and whether to wait; undefined when none is on. */
export function vendorTags(x: unknown): (VendorTags & { w: boolean }) | undefined {
  if (!x || typeof x != "object" || Array.isArray(x)) return;
  const v = x as Record<string, unknown>, out: VendorTags & { w: boolean } = { w: v.w !== false };
  let any = false;
  for (const k of Object.keys(VENDOR_IDS) as VendorKey[]) {
    const id = v[k];
    if (typeof id == "string" && VENDOR_IDS[k].test(id)) { out[k] = id; any = true; }
  }
  return any ? out : undefined;
}
/** The switches a config can turn off, each checked against every event before it leaves the browser. */
export const OFF_KEYS = ["ob", "er", "cl", "cp", "ce", "dl"] as const;
/** A goal without code: reached on a page (`u`, a page rule) or by a click on what a CSS selector names (`s`); one of the two. */
export type Goal = { n: string; u?: string; s?: string; v?: number; c?: string };

/** The ceilings, the same on the edge, in the API and in the browser. */
export const CONFIG_LIMITS = { bytes: 8192, path: 120, params: 5, param: 40, goals: 20, selector: 120, value: 1e9 } as const;
/**
 * A survey trigger (`sv`): an order; a custom event's or click's name, or a form's id, without a *; a page rule
 * (PATH_RULE) after `u:`.
 */
export const SURVEY_TRIGGER = /^(?:o|[ef]:[^*\n]{1,100}|u:\/[^\s,*"'<>\\?#]{0,118}\*?)$/;
/** A conversion's key, as set_conversions takes it. */
export const CONVERSION_KEY = /^[a-z0-9_-]{1,40}$/;

/**
 * The conversion an event of the page is, when the survey asks after it: the key of the first trigger in `sv` that
 * names it. An order is `o`; a custom event or a click `e:<name>`; a form sent `f:<form id>`; a page view
 * `u:<path>`, which a trigger ending in * matches as a prefix. Undefined for anything else, a malformed entry included.
 */
export function surveyFor(sv: unknown, e: { t: string; n?: string; p?: string; fi?: string }): string | undefined {
  // custom and click are the two kinds that start with c; each byte here is paid on every page view
  const x = e.t == "order" ? "o" : e.t == "pageview" ? "u:" + e.p : e.t == "form" ? e.n == "submit" && "f:" + e.fi : e.t[0] == "c" && "e:" + e.n;
  const m = x && Array.isArray(sv) ? (sv as (string[] | null)[]).find((m) => { const a = m?.[0] + ""; return m?.[1] && (a == x || (a.endsWith("*") && x.startsWith(a.slice(0, -1)))); }) : 0;
  return m ? m[1] + "" : undefined;
}
/** A page rule (a path, never a query): starts with /, no spaces, commas, quotes, backslashes, angle brackets, ? or #; a * only at the end. */
export const PATH_RULE = /^\/[^\s,*"'<>\\?#]{0,118}\*?$/;
/** A URL parameter's name. */
export const PARAM_RULE = /^[\w.-]{1,40}$/;
/** A goal's name: as the website's own goals and conversions are named. */
export const GOAL_NAME = /^[a-z0-9_]{1,40}$/;
export const CURRENCY = /^[A-Z]{3}$/;
/**
 * A selector from a narrow grammar: tags, #ids, .classes, *, the combinators (space > + ~) and lists, and attributes by
 * presence or exact value. No pseudo-classes (`:has`, `:checked`, `:placeholder-shown` read a field's state), no partial
 * attribute matches (`^=` `*=` would spell out a value letter by letter), never the `value` attribute.
 */
export const SELECTOR_RULE = /^(?=.*[\w*])(?:[\w\s#.>+~,*-]|\[(?!value\b)[\w-]+(?:="[^"\\\]\n]{0,60}"|=[\w-]{1,60})?\])+$/i;

/** Whether a goal is well formed: a name, exactly one of a page rule and a selector, a value and a currency if any. */
export function goalOk(g: unknown): g is Goal {
  const x = g as Goal, str = (v: unknown, re: RegExp, max: number) => typeof v == "string" && v.length <= max && re.test(v);
  return !!x && typeof x == "object" && str(x.n, GOAL_NAME, 40)
    && (x.u === undefined ? str(x.s, SELECTOR_RULE, CONFIG_LIMITS.selector) : x.s === undefined && str(x.u, PATH_RULE, CONFIG_LIMITS.path))
    && (x.v === undefined || (typeof x.v == "number" && x.v >= 0 && x.v <= CONFIG_LIMITS.value)) && (x.c === undefined || str(x.c, CURRENCY, 3));
}

/** Whether a path matches one of the page rules: `/account/*` (a trailing * is a prefix) or an exact path. */
export function excluded(path: string, patterns: string[]): boolean {
  return patterns.some((raw) => {
    const p = raw.trim();
    if (!p) return false;
    return p.endsWith("*") ? path.startsWith(p.slice(0, -1)) : path === p || path === `${p}/`;
  });
}

/** What the line's own attributes say (data-*), as the script reads them from its tag. */
export type LineAttrs = { cookieless?: string; vitals?: string };
/**
 * What the script does: cookieless counting, the vitals' share; and, for x.js, the goals (each
 * still to be checked by `goalOk`) and whether to read the banner.
 */
export type Effective = { ck: boolean; vt: number; g: unknown[]; cmp: boolean;
  /** What Settings switched off (OFF_KEYS whose value is exactly false). */
  off: string[];
  /** The vendor tags to load (v.js), checked; absent when none is on. */
  vd?: VendorTags & { w: boolean };
  /** The survey's triggers, each read with `surveyFor`; absent when the survey is off. */
  sv?: unknown[] };

/**
 * The line's attributes and the config together, as the script takes them.
 *
 * The config is checked here by type and size, field by field: anything that isn't an object is no config, a field of
 * the wrong type or over its size is dropped, every other key ignored. (Its values are only ever compared, never run
 * or loaded, so the grammar of parameters is the edge's check; goals are checked one by one in x.js.)
 *
 * An attribute that says something wins for what it says (back-compat with lines written before the config), except
 * where the config is the more private. Cookieless counting is the default: a line without `data-cookieless` counts
 * without consent too (nothing kept across visits, nobody identified), so a site without a consent banner still counts
 * and is verified by its first visit. `data-cookieless="off"` on the line sends nothing before consent. Settings
 * (`ck: false`) arrives after the first page view has gone: the edge drops anything without consent, and the script holds
 * what comes after until a yes. So Settings can always switch something off, and never switch on what the line itself
 * switched off.
 */
export function effective(a: LineAttrs, x?: unknown): Effective {
  const c = (x && typeof x == "object" ? x : {}) as Record<string, unknown>;
  const pct = (v: unknown) => (typeof v == "number" && v >= 0 && v <= 100 ? v : undefined);
  return {
    ck: a.cookieless !== "off" && a.cookieless !== "false" && c.ck !== false,
    vt: a.vitals === "all" ? 100 : pct(c.vt) ?? 10,
    g: Array.isArray(c.g) ? c.g : [],
    cmp: c.cmp === true,
    off: OFF_KEYS.filter((k) => c[k] === false),
    vd: vendorTags(c.vd),
    sv: Array.isArray(c.sv) ? c.sv : undefined,
  };
}

/**
 * What a switched-off feature takes out of a batch, applied when it leaves the browser, so what was queued before the
 * config arrived follows it too: events of a kind that's off are dropped (outbound clicks, errors, clicks and forms,
 * the website's own events); with sources off, the referrer, the utm tags and the ad click id leave the page view and the
 * visit's context. `context`: it is the batch's context, not an event. Returns undefined for an event to drop. (Failed
 * requests are errors, so the errors switch drops them.)
 */
export function trim<T extends Record<string, unknown>>(e: T, off: string[], context?: boolean): T | undefined {
  const no = (k?: string) => !!k && off.includes(k), x: Record<string, unknown> = { ...e };
  if (no(DROP[e.t as string]) || (no("ob") && e.n == "outbound")) return;
  if (no("cp")) for (const k of context ? ["sr", "su", "ck", "cv"] : ["r", "u"]) delete x[k];
  return x as T;
}
/** Which switch each kind of event belongs to. */
const DROP: Record<string, string> = { error: "er", custom: "ce", click: "cl", form: "cl" };

/** Elements a click goal never counts: fields (what's typed, passwords, cards) and anything editable. */
export const FIELDS = "input:not([type=submit]):not([type=button]),textarea,select,[contenteditable]";
type El = { closest(s: string): El | null; matches(s: string): boolean };

/** The click goals a click on `target` reaches: the nearest element each selector names; nothing for a click in a field. */
export function clickGoals(target: El | null, goals: Goal[]): Goal[] {
  if (!target?.closest || target.closest(FIELDS)) return [];
  return goals.filter((g) => {
    if (!g.s) return false;
    try { const m = target.closest(g.s); return !!m && !m.matches(FIELDS); } catch { return false; }
  });
}

/**
 * Consent read from the website's banner, when the project turned it on: the last `consent` command's
 * `analytics_storage` in Google's dataLayer (Consent Mode v2), Cookiebot's statistics choice once the visitor answered,
 * OneTrust's active groups (C0002, Performance, is its analytics group). true, false or undefined (nothing said).
 */
export function bannerConsent(w: Record<string, unknown>): boolean | undefined {
  let v: boolean | undefined;
  try {
    const dl = w.dataLayer;
    if (Array.isArray(dl)) for (const a of dl as { 0?: unknown; 2?: { analytics_storage?: unknown } }[]) {
      const s = a && a[0] === "consent" ? a[2]?.analytics_storage : undefined;
      if (s === "granted" || s === "denied") v = s === "granted";
    }
    const cb = w.Cookiebot as { hasResponse?: boolean; consent?: { statistics?: boolean } } | undefined;
    if (cb?.hasResponse) v = !!cb.consent?.statistics;
    const ot = w.OnetrustActiveGroups;
    if (typeof ot == "string" && w.OneTrust) v = ot.split(",").includes("C0002");
  } catch { /* a banner's object we can't read says nothing */ }
  return v;
}
