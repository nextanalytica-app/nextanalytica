import { describe, expect, it } from "vitest";
import { MemoryObjects, s3From, s3Objects } from "../src/objects";

/** Object storage's contract, in memory and against a fake S3 that speaks ListObjectsV2's pages. */
describe("object storage", () => {
  it("in memory: put, get, list by prefix, delete", async () => {
    const m = new MemoryObjects();
    await m.put("a/1", "x"); await m.put("a/2", "y"); await m.put("b/1", "z");
    expect(await m.list("a/")).toEqual(["a/1", "a/2"]);
    expect(new TextDecoder().decode((await m.get("a/1"))!)).toBe("x");
    await m.delete("a/1");
    expect(await m.list("a/")).toEqual(["a/2"]);
  });

  it("S3: signs every request, makes a missing bucket once, follows list pages, path-style", async () => {
    const seen: string[] = [];
    let made = false;
    const fake = (async (r: Request) => {
      seen.push(`${r.method} ${new URL(r.url).pathname}${new URL(r.url).search}`);
      expect(r.headers.get("authorization")).toMatch(/^AWS4-HMAC-SHA256 Credential=key\//);
      if (r.method === "HEAD") return new Response(null, { status: made ? 200 : 404 });
      if (r.method === "PUT" && new URL(r.url).pathname === "/b") { made = true; return new Response(null); }
      if (r.method === "GET" && new URL(r.url).searchParams.get("list-type")) {
        const page2 = new URL(r.url).searchParams.get("continuation-token") === "t2";
        return new Response(page2 ? "<ListBucketResult><Contents><Key>p/2</Key></Contents><IsTruncated>false</IsTruncated></ListBucketResult>"
          : "<ListBucketResult><Contents><Key>p/1 &amp; more</Key></Contents><IsTruncated>true</IsTruncated><NextContinuationToken>t2</NextContinuationToken></ListBucketResult>");
      }
      return new Response(null);
    }) as unknown as typeof fetch;
    const s = s3Objects(s3From({ S3_ENDPOINT: "http://127.0.0.1:9000/", S3_ACCESS_KEY_ID: "key", S3_SECRET_ACCESS_KEY: "secret" }, "b")!, fake);
    await s.put("p/1", "x");
    await s.put("p/2", "y");
    expect(seen.filter((x) => x.startsWith("PUT /b ") || x === "PUT /b").length + seen.filter((x) => x.startsWith("HEAD")).length).toBe(2); // one HEAD, one bucket made
    expect(seen).toContain("PUT /b/p/1");
    expect(await s.list("p/")).toEqual(["p/1 & more", "p/2"]);
    expect(s3From({}, "b")).toBeNull();
  });
});
