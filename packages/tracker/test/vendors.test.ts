import { describe, expect, it } from "vitest";
import { effective, vendorTags } from "../src/config";
import { checkConfig, CONFIG } from "../src/config-check";
import { startVendors, VENDOR_SRC } from "../src/vendors";

/**
 * Vendor tags (Settings → Tags): the config carries ids only, each in its vendor's format; v.js loads each vendor's
 * standard base tag from a fixed address, and leaves a tag already on the page alone.
 */
const IDS = { ga: "G-ABC1234", aw: "AW-123456789", fb: "1234567890123456" };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Page = Parameters<typeof startVendors>[1] & { dataLayer?: any; gtag?: any; fbq?: any };
/** A page as far as the templates touch it: scripts added to head, and a selector over their src. */
function page(srcs: string[] = []) {
  const added: string[] = [];
  const document = {
    createElement: () => ({ async: false, src: "" }),
    head: { appendChild: (t: { src: string }) => { added.push(t.src); } },
    querySelector: (sel: string) => {
      const m = /src\*="([^"]+)"/.exec(sel);
      return m && [...srcs, ...added].some((s) => s.includes(m[1]!)) ? {} : null;
    },
  };
  // Loose on purpose: each test puts its own page state on it.
  return { w: { document } as unknown as Page, added };
}

describe("vendor ids in the config", () => {
  it("keeps only ids in their vendor's format; waiting is the default", () => {
    expect(vendorTags(IDS)).toEqual({ w: true, ...IDS });
    expect(vendorTags({ ...IDS, w: false })?.w).toBe(false);
    expect(vendorTags({ ga: "G-ABC1234", w: "no" })?.w).toBe(true); // only exactly false loads right away
    for (const bad of ["G-1\"><script>", "https://evil.example/x.js", "G-abc", "UA-123-1", " G-ABC1234", "G-ABC1234/x"]) expect(vendorTags({ ga: bad })).toBeUndefined();
    expect(vendorTags({ aw: "AW-12" })).toBeUndefined();
    expect(vendorTags({ fb: "123abc" })).toBeUndefined();
    for (const junk of [null, "x", [], 1, {}]) expect(vendorTags(junk)).toBeUndefined();
    expect(effective({}, { vd: { ga: IDS.ga } }).vd).toEqual({ w: true, ga: IDS.ga });
    expect(effective({}).vd).toBeUndefined();
  });

  it("the edge serves vd only when it's well formed, and the API's strict schema refuses anything else", () => {
    expect(checkConfig({ vd: { ...IDS, w: true } })).toEqual({ vd: { ...IDS, w: true } });
    expect(checkConfig({ vd: { ga: "G-1\"><script>" } })).toEqual({});
    expect(checkConfig({ vd: { ga: IDS.ga, src: "https://evil.example/x.js" } })).toEqual({});
    expect(checkConfig({ vd: { w: false } })).toEqual({}); // no vendor at all
    expect(CONFIG.safeParse({ vd: { fb: IDS.fb } }).success).toBe(true);
    expect(CONFIG.safeParse({ vd: { fb: "1; alert(1)" } }).success).toBe(false);
  });
});

describe("the vendor templates (v.js)", () => {
  it("GA4 and Google Ads share one gtag.js, each with its own config; Meta gets its pixel and one PageView", () => {
    const { w, added } = page();
    expect(startVendors(IDS, w)).toEqual({ ga: "loaded", aw: "loaded", fb: "loaded" });
    expect(added).toEqual([`${VENDOR_SRC.gtag}G-ABC1234`, VENDOR_SRC.fb]);
    const dl = (w.dataLayer as ArrayLike<unknown>[]).map((a) => Array.from(a));
    expect(dl.map((a) => a[0])).toEqual(["js", "config", "config"]);
    expect(dl.slice(1).map((a) => a[1])).toEqual(["G-ABC1234", "AW-123456789"]);
    const q = (w.fbq as unknown as { queue: unknown[][] }).queue;
    expect(q).toEqual([["init", IDS.fb], ["track", "PageView"]]);
  });

  it("every address loaded is a fixed one: an id that isn't its vendor's format loads nothing", () => {
    const { w, added } = page();
    expect(startVendors({ ga: "G-1\"><script>", aw: "AW-1/../x", fb: "https://evil.example/x.js" } as never, w)).toEqual({});
    expect(added).toEqual([]);
    expect(w.dataLayer).toBeUndefined();
    expect(w.fbq).toBeUndefined();
  });

  it("a tag already on the page is left alone, so nothing is counted twice", () => {
    const { w, added } = page();
    w.dataLayer = [["config", "G-ABC1234"]];
    const queue = [["init", IDS.fb]];
    w.fbq = Object.assign(() => undefined, { queue });
    expect(startVendors(IDS, w)).toEqual({ ga: "present", aw: "loaded", fb: "present" });
    expect(added).toEqual([`${VENDOR_SRC.gtag}AW-123456789`]);
    expect(queue).toEqual([["init", IDS.fb]]);
  });

  it("gtag.js already loaded for another id: our id is configured on it, the script isn't added again", () => {
    const { w, added } = page(["https://www.googletagmanager.com/gtag/js?id=G-OTHER99"]);
    const calls: unknown[][] = [];
    w.dataLayer = [];
    w.gtag = Object.assign((...a: unknown[]) => { calls.push(a); }, {});
    expect(startVendors({ ga: IDS.ga }, w)).toEqual({ ga: "loaded" });
    expect(added).toEqual([]);
    expect(calls).toEqual([["config", IDS.ga]]);
  });

  it("another Meta pixel on the page: ours is added and its PageView goes to ours only", () => {
    const { w, added } = page();
    const calls: unknown[][] = [];
    w.fbq = Object.assign((...a: unknown[]) => { calls.push(a); }, { queue: [["init", "999999"]] });
    expect(startVendors({ fb: IDS.fb }, w)).toEqual({ fb: "loaded" });
    expect(added).toEqual([]);
    expect(calls).toEqual([["init", IDS.fb], ["trackSingle", IDS.fb, "PageView"]]);
  });

  it("one vendor failing doesn't stop the next", () => {
    const { w, added } = page();
    Object.defineProperty(w, "dataLayer", { get: () => { throw new Error("broken page"); } });
    expect(startVendors(IDS, w)).toEqual({ fb: "loaded" });
    expect(added).toEqual([VENDOR_SRC.fb]);
  });
});
