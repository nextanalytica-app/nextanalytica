import { z } from "zod";
import { CONFIG_LIMITS as L, CONVERSION_KEY, CURRENCY, GOAL_NAME, goalOk, PARAM_RULE, PATH_RULE, SELECTOR_RULE, SURVEY_TRIGGER, VENDOR_IDS, type Goal, type TrackerConfig, type VendorTags } from "./config";

/**
 * The remote config's schema (rule: validate every request body with a schema): the API checks what it writes into a
 * project key's edge entry, and the edge checks it again before serving it to browsers. Only the edge and the API
 * import this file (zod stays out of the script, as with wire-check.ts).
 *
 * Field by field: a field that fails is left out and the rest still served, so one bad goal never takes the identity
 * with it; an unknown key is dropped. The served JSON is at most 8 KB.
 */
const PATH = z.string().max(L.path).regex(PATH_RULE);
const GOAL = z.strictObject({
  n: z.string().regex(GOAL_NAME),
  u: PATH.optional(),
  s: z.string().max(L.selector).regex(SELECTOR_RULE).optional(),
  v: z.number().min(0).max(L.value).optional(),
  c: z.string().regex(CURRENCY).optional(),
}).refine((g) => (g.u === undefined) !== (g.s === undefined), "a page rule or a selector, one of the two") satisfies z.ZodType<Goal>;

/** Vendor tags: ids in their vendors' formats, at least one; never a URL or a script (vendors.ts holds the addresses). */
export const VENDOR_TAGS = z.strictObject({
  w: z.boolean().optional(),
  ga: z.string().regex(VENDOR_IDS.ga).optional(),
  aw: z.string().regex(VENDOR_IDS.aw).optional(),
  fb: z.string().regex(VENDOR_IDS.fb).optional(),
}).refine((v) => !!(v.ga || v.aw || v.fb), "at least one vendor's id") satisfies z.ZodType<VendorTags>;

/** How many survey triggers a config carries: a conversion's page rule takes two (with and without its trailing /). */
export const SURVEY_MAX = 40;
/** A survey trigger and the key of the conversion it is (config.ts `sv`). */
const SURVEY_PAIR = z.tuple([z.string().regex(SURVEY_TRIGGER), z.string().regex(CONVERSION_KEY)]);

/** Every field's schema, each checked on its own. `sq`, `nr` and `fz` are retired, never reused: still checked and served, no longer read by the tag. */
export const CONFIG_FIELDS = {
  ck: z.boolean(),
  vt: z.number().min(0).max(100),
  sq: z.array(z.string().regex(PARAM_RULE)).max(L.params),
  g: z.array(GOAL).max(L.goals),
  cmp: z.boolean(),
  // What the owner switched off: booleans only, false meaning off.
  ob: z.boolean(), er: z.boolean(), nr: z.boolean(), cl: z.boolean(), fz: z.boolean(), cp: z.boolean(), ce: z.boolean(), dl: z.boolean(),
  vd: VENDOR_TAGS,
  sv: z.array(SURVEY_PAIR).max(SURVEY_MAX),
} satisfies { [K in keyof Required<TrackerConfig>]: z.ZodType<TrackerConfig[K]> };
/** The whole config, strict: what the API means to write. */
export const CONFIG = z.strictObject(Object.fromEntries(Object.entries(CONFIG_FIELDS).map(([k, s]) => [k, s.optional()])) as { [K in keyof typeof CONFIG_FIELDS]: z.ZodOptional<(typeof CONFIG_FIELDS)[K]> });

/** The config as it may be served: each known field that passes its schema (a goal list keeps its well-formed goals), nothing else. */
export function checkConfig(x: unknown): TrackerConfig {
  if (!x || typeof x != "object" || Array.isArray(x)) return {};
  const o = x as Record<string, unknown>, out: Record<string, unknown> = {};
  for (const [k, s] of Object.entries(CONFIG_FIELDS)) {
    if (o[k] === undefined) continue;
    // a goal list keeps its well-formed goals, a survey list its well-formed pairs: one bad entry never takes the rest
    const r = k === "g" && Array.isArray(o.g) ? { success: true as const, data: o.g.filter((g) => GOAL.safeParse(g).success && goalOk(g)).slice(0, L.goals) }
      : k === "sv" && Array.isArray(o.sv) ? { success: true as const, data: o.sv.filter((x) => SURVEY_PAIR.safeParse(x).success).slice(0, SURVEY_MAX) }
      : s.safeParse(o[k]);
    if (r.success) out[k] = r.data;
  }
  const c = out as TrackerConfig;
  // The bounds above keep it far under; the ceiling is a promise to the browser, which ignores anything bigger.
  return JSON.stringify(c).length <= L.bytes ? c : { ...(c.ck !== undefined ? { ck: c.ck } : {}) };
}
