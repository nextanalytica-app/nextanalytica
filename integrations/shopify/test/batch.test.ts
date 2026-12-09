/** The checkout pixel's batches (plan 2026-11-30-shopify-pixel-2, Task 8): our wire format, as the edge checks it. */
import { describe, expect, it } from "vitest";
import { checkBatch } from "@nextanalytica/tracker/wire-check";
import { checkoutBatch, parseNa } from "../extensions/pixel/src/batch";

const SHOP = "a.myshopify.com", KEY = "na_TestKey123", NOW = 1_796_000_000_000;
const SID = "0b4f6c1e-aaaa-bbbb-cccc-000000000001", ID = "9d2e4f10-dddd-eeee-ffff-000000000002";
const done = (o: Record<string, unknown> = {}) => ({ name: "checkout_completed", timestamp: "2026-11-30T15:29:42.000Z",
  data: { checkout: { attributes: [{ key: "__na", value: `${SID}.${ID}` }], totalPrice: { amount: 749.95 }, currencyCode: "UAH", email: "ann@example.com",
    order: { id: "gid://shopify/Order/7631182037288", customer: { id: "gid://shopify/Customer/77", isFirstOrder: true } }, ...o } } });

describe("checkoutBatch", () => {
  it("a purchase is an order on the visit, as the pulled row names it, and links the customer to the device after consent", () => {
    const b = checkoutBatch(done(), { key: KEY, shop: SHOP, na: parseNa(`${SID}.${ID}`), analytics: true, now: NOW }) as { k: string; c: object; e: Record<string, unknown>[] };
    expect(checkBatch(b)).toMatchObject({ ok: true });
    expect(b.k).toBe(KEY);
    expect(b.c).toEqual({ cs: "granted", v: "shopify-pixel-1" });
    expect(b.e[0]).toMatchObject({ t: "order", sid: SID, vid: ID, di: ID, p: "/checkout", rf: `order:${SHOP}:7631182037288`, gv: 749.95, cu: "UAH" });
    expect(b.e[1]).toMatchObject({ t: "identify", sid: SID, vid: ID, di: `shopify:${SHOP}:77`, ai: ID });
    expect(JSON.stringify(b)).not.toMatch(/example\.com/);
  });
  it("without consent: the visit only, no device, no customer", () => {
    const b = checkoutBatch(done(), { key: KEY, shop: SHOP, na: parseNa(SID), analytics: false, now: NOW }) as { c: object; e: Record<string, unknown>[] };
    expect(checkBatch(b)).toMatchObject({ ok: true });
    expect(b.c).toEqual({ cs: "none", v: "shopify-pixel-1" });
    expect(b.e).toHaveLength(1);
    expect(b.e[0]).toMatchObject({ t: "order", sid: SID, vid: SID });
    expect(b.e[0]).not.toHaveProperty("di");
  });
  it("the checkout's steps and a cart add are custom events on the visit", () => {
    for (const [name, n] of [["checkout_started", "checkout_started"], ["payment_info_submitted", "payment_info_submitted"], ["product_added_to_cart", "add_to_cart"]] as const) {
      const b = checkoutBatch({ name, timestamp: "2026-11-30T15:29:00.000Z", data: { checkout: { totalPrice: { amount: 10 }, currencyCode: "EUR" } } },
        { key: KEY, shop: SHOP, na: parseNa(SID), analytics: true, now: NOW }) as { e: Record<string, unknown>[] };
      expect(checkBatch(b)).toMatchObject({ ok: true });
      expect(b.e[0]).toMatchObject({ t: "custom", n, sid: SID });
    }
  });
  it("no visit (a direct link to checkout, nothing stored): nothing is sent; the order still comes by the pull", () => {
    expect(checkoutBatch(done({ attributes: [] }), { key: KEY, shop: SHOP, na: null, analytics: true, now: NOW })).toBeNull();
  });
  it("only our own __na value counts, as the order pull reads it", () => {
    expect(parseNa(`${SID}.${ID}`)).toEqual({ sid: SID, id: ID });
    expect(parseNa(SID)).toEqual({ sid: SID, id: "" });
    for (const v of ["x", "a.b.c", "<script>.x", "z".repeat(300), null, undefined]) expect(parseNa(v)).toBeNull();
  });
});
