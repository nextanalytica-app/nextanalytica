/**
 * The migrate job sends every ClickHouse statement to every host of a region (users, roles, row policies and the
 * `sessions_mv` view are local to the host that gets them, so a replica that never got them can't take over), and refuses
 * to start when the URLs it was given are not the cluster's hosts.
 */
import { describe, expect, it } from "vitest";
import { checkClusterSize, clickhouseHosts } from "../src/clickhouse-access.ts";

describe("MIGRATE_CLICKHOUSE_<REGION>_URL", () => {
  it("is one URL as before", () => {
    expect(clickhouseHosts("http://na:pw@clickhouse:8123/nextanalytica")).toEqual(["http://na:pw@clickhouse:8123/nextanalytica"]);
  });
  it("may list several, with spaces around the commas", () => {
    expect(clickhouseHosts("http://na:pw@ch1:8123/nextanalytica , http://na:pw@ch2:8123/nextanalytica"))
      .toEqual(["http://na:pw@ch1:8123/nextanalytica", "http://na:pw@ch2:8123/nextanalytica"]);
  });
  it("refuses an empty entry, a trailing comma and an empty value", () => {
    for (const v of ["http://a/db,,http://b/db", "http://a/db,", ",http://a/db", "", "  "]) expect(() => clickhouseHosts(v), v).toThrow(/empty/i);
  });
});

describe("the cluster's size against the URLs given", () => {
  it("passes when they are the same number", () => {
    expect(() => checkClusterSize(1, 1)).not.toThrow();
    expect(() => checkClusterSize(2, 2)).not.toThrow();
  });
  it("throws with both numbers when they differ, a cluster of none included", () => {
    expect(() => checkClusterSize(2, 1)).toThrow(/2 hosts.*1 URL/s);
    expect(() => checkClusterSize(1, 3)).toThrow(/1 host.*3 URLs/s);
    expect(() => checkClusterSize(0, 1)).toThrow(/0 hosts.*1 URL/s);
  });
});
