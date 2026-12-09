/**
 * The checkout pixel's batches, in the tag's own wire format (packages/tracker/src/wire.ts), so the edge takes them as
 * the tag's: the visit comes from the cart's `__na` (the tag's s.js wrote it; Shopify carries it to checkout), else
 * from the tag's own storage. No visit, nothing sent: the order still arrives by the hourly pull.
 *
 * A purchase is an `order` on the visit with the pulled row's own reference (`order:<shop>:<id>`), so the two are one
 * order. After consent it also links the Shopify customer to the device (`identify`). Nothing about the buyer is
 * read: no email, no name, no address.
 */
export type Na = { sid: string; id: string };
type Money = { amount?: number | string } | undefined;
export type PixelEvent = { name: string; timestamp?: string;
  data?: { checkout?: { attributes?: { key: string; value?: string | null }[]; totalPrice?: Money; currencyCode?: string;
    order?: { id?: string | null; customer?: { id?: string | null } | null } | null } } };

const NA = /^([A-Za-z0-9-]{8,64})(?:\.([A-Za-z0-9-]{8,64}))?$/;
/** Our cart attribute's value, as the order pull reads it (apps/worker/src/sources/shopify.ts parseNa). */
export function parseNa(value: string | null | undefined): Na | null {
  const m = NA.exec(value ?? "");
  return m ? { sid: m[1]!, id: m[2] ?? "" } : null;
}

/** Shopify's event names, as the tag names custom events. */
const STEPS: Record<string, string> = {
  checkout_started: "checkout_started", checkout_contact_info_submitted: "checkout_contact_info_submitted",
  checkout_shipping_info_submitted: "checkout_shipping_info_submitted", payment_info_submitted: "payment_info_submitted",
  product_added_to_cart: "add_to_cart",
};
const digits = (gid: string | null | undefined) => /(\d{1,20})$/.exec(gid ?? "")?.[1] ?? null;
const amount = (m: Money) => { const n = Number(m?.amount); return Number.isFinite(n) ? n : undefined; };

/** The batch for one of the pixel's events, or null when there is no visit or nothing to send. */
export function checkoutBatch(ev: PixelEvent, o: { key: string; shop: string; na: Na | null; analytics: boolean; now: number }): object | null {
  if (!o.na) return null;
  const c = ev.data?.checkout ?? {};
  const device = o.analytics && o.na.id ? o.na.id : "";
  const ts = Date.parse(ev.timestamp ?? "") || o.now;
  const base = { ts, sid: o.na.sid, vid: device || o.na.sid, ...(device ? { di: device } : {}), p: "/checkout" };
  const e: Record<string, unknown>[] = [];
  if (ev.name === "checkout_completed") {
    const id = digits(c.order?.id);
    if (!id) return null;
    e.push({ ...base, t: "order", rf: `order:${o.shop}:${id}`, gv: amount(c.totalPrice), cu: c.currencyCode?.slice(0, 3) });
    const customer = digits(c.order?.customer?.id);
    if (device && customer) e.push({ ...base, t: "identify", di: `shopify:${o.shop}:${customer}`, ai: device });
  } else if (STEPS[ev.name]) {
    e.push({ ...base, t: "custom", n: STEPS[ev.name], gv: amount(c.totalPrice), cu: c.currencyCode?.slice(0, 3) });
  } else return null;
  return { k: o.key, c: { cs: o.analytics ? "granted" : "none", v: "shopify-pixel-1" }, e: e.map(x => Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined))) };
}
