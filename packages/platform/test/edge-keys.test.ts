import { describe, expect, it } from "vitest";
import { workerEdgeKeys } from "../src/edge-keys";

const capture = (status = 204) => {
  const seen: { url: string; headers: Record<string, string>; body: any }[] = [];
  const f = (async (url: string, init: RequestInit) => { seen.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) }); return new Response(null, { status }); }) as unknown as typeof fetch;
  return { seen, f };
};

describe("the edge Worker's admin door for keys", () => {
  it("posts each op with the admin token", async () => {
    const c = capture(), keys = workerEdgeKeys({ url: "https://t.nextanalytica.app/", token: "adm" }, c.f);
    await keys.put("na_northwind", { projectId: "p1", domain: "northwind.io" });
    await keys.remove("na_northwind");
    await keys.putPreview("hk1", { projectId: "p1", domains: ["northwind.io"] });
    await keys.removePreview("hk1");
    await keys.putServerKey("ab12", "na_northwind");
    await keys.removeServerKey("ab12");
    expect(c.seen.every(s => s.url === "https://t.nextanalytica.app/_admin/keys" && s.headers.authorization === "Bearer adm")).toBe(true);
    expect(c.seen.map(s => s.body)).toEqual([
      { op: "put", key: "na_northwind", value: { projectId: "p1", domain: "northwind.io" } },
      { op: "remove", key: "na_northwind" },
      { op: "putPreview", key: "hk1", value: { projectId: "p1", domains: ["northwind.io"] } },
      { op: "removePreview", key: "hk1" },
      { op: "putServerKey", key: "ab12", value: { key: "na_northwind" } },
      { op: "removeServerKey", key: "ab12" },
    ]);
  });

  it("a refusal throws with the status, never the token", async () => {
    const keys = workerEdgeKeys({ url: "https://t.nextanalytica.app", token: "adm_secret" }, capture(401).f);
    const err = await keys.remove("k").then(() => null, (e: Error) => e);
    expect(err?.message).toBe("edge admin answered 401");
    expect(String(err)).not.toContain("adm_secret");
  });
});
