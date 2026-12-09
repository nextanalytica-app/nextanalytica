import { z } from "zod";
import { FORM_STEPS, invalid, MAX_BATCH, RELEASE_LABEL, TYPES, type AppContext, type EventType, type FormStep, type WireBatch, type WireContext, type WireEvent } from "./wire";

/**
 * The edge's check of a batch: the reasons `invalid` gives (the key, the sizes, what may never be sent), then a
 * schema with every field of the wire format, its type and a ceiling on its size, so a field of the wrong type (a
 * leave's `ms` as text, a value as a string, a property that isn't text) is refused at the edge instead of reaching
 * Kafka and failing the column store's insert. Only the edge imports this file: the script websites load (t.js) must
 * not carry zod, so nothing in wire.ts, index.ts or browser.ts imports it.
 *
 * Unknown keys are dropped, not refused: a newer tracker may send a field before the edge that reads it is deployed,
 * and refusing the whole batch would lose the visit. What's dropped never reaches a row.
 */
const s = (max: number) => z.string().max(max);
export { RELEASE_LABEL } from "./wire";
const n = z.number();
const int = z.number().int();

const UTM = z.object({ s: s(512).optional(), m: s(512).optional(), c: s(512).optional(), ct: s(512).optional(), tm: s(512).optional() });
const PROPS = (max: number) => z.record(s(100), s(500)).refine((r) => Object.keys(r).length <= max, `at most ${max} properties`);

/** The app context: a bad one is dropped whole (and the batch with no route is dropped like another site's), never the batch's other fields. */
export const APP_ID = /^[A-Za-z0-9._-]{1,200}$/;
const APP = z.object({
  id: z.string().regex(APP_ID), pl: z.enum(["ios", "android"]), v: s(40).optional(), b: s(40).optional(),
  os: s(20).optional(), osv: s(20).optional(), dm: s(60).optional(), dev: z.boolean().optional(),
}) satisfies z.ZodType<AppContext>;

const CONTEXT = z.object({
  ss: n.optional(), sr: s(512).optional(), su: UTM.optional(), ck: s(60).optional(), cv: s(200).optional(),
  lg: s(40).optional(), cs: z.enum(["granted", "none"]).optional(), v: s(40).optional(),
  // a bad release (too long, not text, not a label) is dropped, never the batch: it must not cost the visit
  rl: z.string().regex(RELEASE_LABEL).optional().catch(undefined),
  ap: APP.optional().catch(undefined),
  g: z.record(s(40), s(100)).refine((r) => Object.keys(r).length <= 5, "at most 5 groups").optional(),
  au: z.literal(1).optional(),
}) satisfies z.ZodType<WireContext>;

// A session id is never empty. The edge stores its hash, so every empty one on a project would be one
// visit, erased or exported together; our tracker always sets one, and a sender that doesn't is refused here.
const EVENT_FIELDS = z.object({
  t: z.enum(TYPES as readonly EventType[] as [EventType, ...EventType[]]), ts: n, sid: s(64).min(1), vid: s(64), di: s(200).optional(), p: s(2048),
  pv: s(64).optional(), sq: int.optional(), h: s(255).optional(), ti: s(200).optional(), ps: int.min(0).max(999).optional(),
  r: s(2048).optional(), u: UTM.optional(), d: z.enum(["desktop", "mobile", "tablet"]).optional(),
  ms: n.min(0).optional(), md: n.min(0).max(100).optional(),
  n: s(60).optional(), th: s(255).optional(), fx: s(20).optional(),
  fi: s(200).optional(), fl: s(100).optional(),
  vt: z.object({ lcp: n.optional(), inp: n.optional(), cls: n.optional(), fcp: n.optional(), ttfb: n.optional() }).optional(),
  err: s(500).optional(), es: s(500).optional(), st: s(4096).optional(),
  // a kind this edge doesn't know is dropped, never the batch
  ek: z.literal("request").optional().catch(undefined),
  pr: PROPS(10).optional(), gv: n.optional(), cu: s(10).optional(), rf: s(100).optional(),
  ai: s(200).optional(), pp: PROPS(20).optional(),
  gt: s(40).optional(), gk: s(100).optional(), gp: PROPS(20).optional(),
}) satisfies z.ZodType<WireEvent>;
const EVENT = EVENT_FIELDS.refine((e) => e.t !== "form" || FORM_STEPS.includes(e.n as FormStep), { message: "a form event names its step", path: ["n"] });

export const WIRE_BATCH = z.object({ k: s(60), c: CONTEXT.optional(), e: z.array(EVENT).min(1).max(MAX_BATCH) }) satisfies z.ZodType<WireBatch>;

/**
 * Every field of the wire format has its place in the schema: these don't compile while a key of the type is missing
 * from the schema (a field added to the tracker's types without a check would otherwise be dropped at the edge).
 */
type Covers<T, S> = [Exclude<keyof T, keyof S>] extends [never] ? true : { missing: Exclude<keyof T, keyof S> };
const covers = <T, S>(ok: Covers<T, S>) => ok;
covers<WireEvent, typeof EVENT_FIELDS.shape>(true);
covers<WireContext, typeof CONTEXT.shape>(true);
covers<WireBatch, typeof WIRE_BATCH.shape>(true);
covers<import("./wire").Utm, typeof UTM.shape>(true);

/** The shapes' keys, for the guard test. */
export const WIRE_KEYS = { event: Object.keys(EVENT_FIELDS.shape), context: Object.keys(CONTEXT.shape) };

export type Checked = { ok: true; batch: WireBatch } | { ok: false; reason: string };

/** A batch from the outside world: the known reasons first, then the schema. Never says what the value was. */
export function checkBatch(body: unknown): Checked {
  const why = invalid(body);
  if (why) return { ok: false, reason: why };
  const r = WIRE_BATCH.safeParse(body);
  if (r.success) return { ok: true, batch: r.data as WireBatch };
  const i = r.error.issues[0]!;
  return { ok: false, reason: `bad field ${i.path.join(".")}: ${i.code}` };
}
