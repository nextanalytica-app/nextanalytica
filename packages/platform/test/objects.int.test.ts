import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { IT, IT_BUCKETS } from "../../../vitest.shared";
import { s3From, s3Objects } from "../src/objects";

/**
 * Object storage on the local stack: SeaweedFS's S3, with the dev-only keys of infra/dev.env. One bucket for
 * every test run (SeaweedFS reserves gigabytes per bucket), a prefix of this run's own, emptied after.
 */
const env = Object.fromEntries(readFileSync(new URL("../../../infra/dev.env", import.meta.url), "utf8").split("\n").filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));

describe("S3 object storage", () => {
  it("makes its bucket, puts, lists by prefix, reads and deletes", async () => {
    const s = s3Objects(s3From(env, IT_BUCKETS.objects)!);
    const run = `${IT.name("objects")}/`;
    await s.put(`${run}events/site=kava/date=2026-10-21/part-0.parquet`, new Uint8Array([1, 2, 3]));
    await s.put(`${run}events/site=kava/date=2026-10-22/part-0.parquet`, "two");
    await s.put(`${run}events/site=northwind/date=2026-10-22/part-0.parquet`, "other project");
    expect(await s.list(`${run}events/site=kava/`)).toEqual([`${run}events/site=kava/date=2026-10-21/part-0.parquet`, `${run}events/site=kava/date=2026-10-22/part-0.parquet`]);
    expect([...(await s.get(`${run}events/site=kava/date=2026-10-21/part-0.parquet`))!]).toEqual([1, 2, 3]);
    expect(await s.get("nope")).toBeNull();
    for (const k of await s.list(run)) await s.delete(k);
    expect(await s.list(run)).toEqual([]);
  });
});
