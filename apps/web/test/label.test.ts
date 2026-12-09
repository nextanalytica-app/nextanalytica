/** A project is shown by its domain, else by its name (a project an agent made before the app was deployed). */
import { describe, expect, it } from "vitest";
import { appLine, keptFor, label, listLine, pollEvery } from "../src/lib/api.ts";

describe("a project's label", () => {
  it("is its domain when it has one", () => {
    expect(label({ name: "shop", domain: "shop.io" })).toBe("shop.io");
  });
  it("is its name while it has no domain yet", () => {
    expect(label({ name: "my-app", domain: null })).toBe("my-app");
  });
});

describe("a project's line in the list", () => {
  it("is live once the project is, whether a domain was verified or the agent's go_live made it so", () => {
    expect(listLine({ live: true, verified: false, people: 1 })).toBe("Live, 1 person with access");
    expect(listLine({ live: true, verified: true, people: 3 })).toBe("Live, 3 people with access");
  });
  it("is not tracking until then", () => {
    expect(listLine({ live: false, verified: false, people: 1 })).toBe("Not tracking until the tag is found");
  });
});

describe("how often a project's page asks again", () => {
  const p = (live: boolean, agentRead: boolean) => ({ live, setup: { agentRead } });
  it("every 5 seconds while the project isn't live", () => {
    expect(pollEvery(p(false, false))).toBe(5000);
  });
  it("stops once the project is live, also when go_live made it so without a verified domain", () => {
    expect(pollEvery(p(true, true))).toBe(false);
  });
  it("every 10 seconds while live but the agent hasn't read yet", () => {
    expect(pollEvery(p(true, false))).toBe(10_000);
  });
  it("not at all before the first answer", () => {
    expect(pollEvery(undefined)).toBe(false);
  });
});

describe("an app's row in Tracking", () => {
  it("names the platform in its own spelling and the id", () => {
    expect(appLine({ id: "1", platform: "ios", appId: "com.example.shop", verifiedAt: null }).platform).toBe("iOS");
    expect(appLine({ id: "2", platform: "android", appId: "com.example.shop", verifiedAt: null })).toMatchObject({ platform: "Android", appId: "com.example.shop" });
  });
  it("is verified once its first release build was seen, and waiting until then", () => {
    expect(appLine({ id: "1", platform: "ios", appId: "a.b", verifiedAt: "2026-11-19T10:00:00Z" }).state).toBe("Verified");
    expect(appLine({ id: "1", platform: "ios", appId: "a.b", verifiedAt: null }).state).toBe("Waiting for a release build");
  });
});

describe("the history a project keeps, as people read it", () => {
  it("is in months once it is two or more", () => {
    expect(keptFor(400)).toBe("13 months");
    expect(keptFor(760)).toBe("25 months");
    expect(keptFor(365)).toBe("12 months");
    expect(keptFor(90)).toBe("3 months");
  });
  it("is in days while it is shorter", () => {
    expect(keptFor(30)).toBe("30 days");
    expect(keptFor(1)).toBe("1 day");
  });
});
