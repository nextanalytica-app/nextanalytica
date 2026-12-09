/** Which property a Google source reads (src/sources/choice.ts, gsc.ts): one exact match by itself, else the person. */
import { describe, expect, it } from "vitest";
import { matchHost, pick } from "../src/sources/choice.ts";
import { siteCandidates } from "../src/sources/gsc.ts";

describe("choosing a source's property", () => {
  it("matches a host to the project's domains: the same site (with or without www), a subdomain, or another site", () => {
    expect(matchHost("www.northwind.com", ["northwind.com"])).toBe("exact");
    expect(matchHost("blog.northwind.com", ["northwind.com"])).toBe("sub");
    expect(matchHost("northwind.io", ["northwind.com"])).toBe("other");
    expect(matchHost("shop.io", ["northwind.com", "shop.io"])).toBe("exact"); // an extra domain from Tracking counts too
  });
  it("takes one exact match by itself; asks when there are several or none; keeps a choice while it's there", () => {
    const one = [{ id: "a", name: "A", uri: "", match: "exact" as const }, { id: "b", name: "B", uri: "", match: "other" as const }];
    expect(pick(one, null)).toEqual({ id: "a" });
    expect(pick([...one, { id: "c", name: "C", uri: "", match: "exact" as const }], null)).toEqual({ id: null, lost: false });
    expect(pick([{ id: "b", name: "B", uri: "", match: "other" as const }], null)).toEqual({ id: null, lost: false });
    expect(pick(one, "b")).toEqual({ id: "b" }); // the person's pick wins over the match
    expect(pick(one, "gone")).toEqual({ id: null, lost: true });
  });
  it("Search Console: a domain property covers its prefixes, so it is one match, not three", () => {
    const sites = [{ siteUrl: "sc-domain:northwind.com" }, { siteUrl: "https://northwind.com/" }, { siteUrl: "https://www.northwind.com/" }, { siteUrl: "https://other.io/" },
      { siteUrl: "https://hidden.com/", permissionLevel: "siteUnverifiedUser" }];
    const c = siteCandidates(["northwind.com"], sites);
    expect(c.map(x => [x.id, x.match])).toEqual([["sc-domain:northwind.com", "exact"], ["https://other.io/", "other"]]);
    expect(pick(c, null)).toEqual({ id: "sc-domain:northwind.com" });
    // without the domain property, the https and www prefixes are two exact matches: the person chooses
    expect(pick(siteCandidates(["northwind.com"], sites.slice(1)), null)).toEqual({ id: null, lost: false });
  });
});
