import { describe, expect, it } from "vitest";
import { CLOUD_ACTION, CLOUD_CONNECTOR_ROWS, CLOUD_FRESH, CLOUD_HOW, CLOUD_ONLY, CLOUD_SIGNUP, cloudGives, IN_CLOUD_HOW } from "../src/cloud.ts";
import { CONNECTORS } from "../src/connectors.ts";
import { FEATURES, IN_CLOUD } from "../src/features.ts";
import { CLOUD_SOURCES, sourceByKind } from "../src/sources.ts";

describe("what only the cloud has, and how to get it", () => {
  it("the way there is the cloud's web app, said in one sentence with what doesn't come along", () => {
    expect(CLOUD_SIGNUP).toBe("https://dash.nextanalytica.app");
    expect(CLOUD_ACTION).toBe("Connect in the cloud");
    expect(CLOUD_HOW).toBe("To get it, sign up at https://dash.nextanalytica.app and add the site there; history collected on a self-host isn't carried over.");
    expect(IN_CLOUD_HOW).toBe(`${IN_CLOUD} ${CLOUD_HOW}`);
    expect(CLOUD_FRESH).toMatch(/isn't carried over\.$/);
  });
  it("the list names every money feature and the Shopify app, once each, with a line", () => {
    expect(CLOUD_ONLY.map(x => x.id).sort()).toEqual([...FEATURES, "shopify_app"].sort());
    for (const x of CLOUD_ONLY) { expect(x.name, x.id).not.toBe(""); expect(x.gives, x.id).toMatch(/\.$/); expect(x.gives.length, x.id).toBeLessThanOrEqual(70); }
    expect(cloudGives("scheduled_skills")).toBe("A skill runs on the schedule you set and reports what it finds.");
  });
  it("the source lines name every source of the cloud's, each under its own kind", () => {
    for (const k of CLOUD_SOURCES) {
      const x = sourceByKind(k)!;
      expect(cloudGives(x.cat === "ads" ? "ad_sources" : "revenue_sources"), k).toContain(x.name);
    }
  });
  it("the words carry no amount of money and no middle dot", () => {
    const all = [CLOUD_HOW, CLOUD_FRESH, CLOUD_ACTION, ...CLOUD_ONLY.flatMap(x => [x.name, x.gives]), ...CLOUD_CONNECTOR_ROWS.map(p => p.row.description)].join(" ");
    expect(all).not.toMatch(/[$€£₴·]|\b(usd|eur)\b/i);
  });
  it("the cloud's connectors are named with no address, each after a row the open catalogue has", () => {
    expect(CLOUD_CONNECTOR_ROWS.map(p => p.row.name).sort()).toEqual(["Gorgias", "Klaviyo"]);
    for (const p of CLOUD_CONNECTOR_ROWS) {
      expect(p.row.url, p.row.id).toBeUndefined();
      expect(CONNECTORS.some(c => c.id === p.after), p.row.id).toBe(true);
      expect(CONNECTORS.some(c => c.id === p.row.id), p.row.id).toBe(false);
    }
  });
});
