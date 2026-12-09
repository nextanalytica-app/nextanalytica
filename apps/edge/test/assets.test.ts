import { readFileSync } from "node:fs";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { ALIAS_CACHE, IMMUTABLE_CACHE } from "../../../packages/tracker/served.mjs";
import { encodingFor, serveAsset, type Assets } from "../src/assets";

/**
 * The tracker's files, served by the Worker from the assets binding: Brotli or gzip from the build's `z/` copies,
 * with `Content-Encoding` set and nothing compressed again; the plain file when no copy is taken or there is none.
 */
const plain = "/*t.js*/ console.log('the tag')";
const HASH = "/a/abcdefghijklmnopqrstuvwxyz012345.js", OLD = "/a/OLD-efghijklmnopqrstuvwxyz012345.js";
const files: Record<string, { body: Uint8Array; etag: string }> = {
  "/t.js": { body: new TextEncoder().encode(plain), etag: '"t-plain"' },
  "/z/t.js.br": { body: brotliCompressSync(plain), etag: '"t-br"' },
  "/z/t.js.gz": { body: gzipSync(plain, { level: 9 }), etag: '"t-gz"' },
  [HASH]: { body: new TextEncoder().encode(plain), etag: '"a-plain"' },
  [`/z${HASH}.br`]: { body: brotliCompressSync(plain), etag: '"a-br"' },
  [`/z${HASH}.gz`]: { body: gzipSync(plain, { level: 9 }), etag: '"a-gz"' },
  // an earlier release's copy, carried forward without z/ copies
  [OLD]: { body: new TextEncoder().encode("/*old*/"), etag: '"old"' },
};
/** A fake binding: answers by path, 304 on a matching `If-None-Match`, and notes what it was asked. */
function binding() {
  const asked: Request[] = [];
  const assets: Assets = {
    async fetch(req) {
      asked.push(req);
      const f = files[new URL(req.url).pathname];
      if (!f) return new Response("Not found", { status: 404 });
      if ([f.etag, `W/${f.etag}`].includes(req.headers.get("if-none-match") ?? "")) return new Response(null, { status: 304, headers: { etag: f.etag } });
      return new Response(req.method === "HEAD" ? null : f.body, { headers: { etag: f.etag, "content-type": "application/javascript" } });
    },
  };
  return { assets, asked };
}
const get = (path: string, headers: Record<string, string> = {}) => {
  const url = new URL(`https://t.nextanalytica.app${path}`);
  return [new Request(url, { headers }), url] as const;
};
const bytes = async (r: Response) => new Uint8Array(await r.arrayBuffer());

describe("encodingFor: the copy an Accept-Encoding takes", () => {
  it("Brotli first, then gzip, by explicit token only; q=0 refuses", () => {
    expect(encodingFor("gzip, deflate, br")).toBe("br");
    expect(encodingFor("gzip")).toBe("gzip");
    expect(encodingFor("br;q=0, gzip")).toBe("gzip");
    expect(encodingFor("BR")).toBe("br");
    expect(encodingFor("identity")).toBeNull();
    expect(encodingFor("")).toBeNull();
    expect(encodingFor(null)).toBeNull();
  });
});

describe("serveAsset: the tracker's files from the Worker", () => {
  it("serves /t.js as Brotli", async () => {
    const { assets, asked } = binding();
    const r = (await serveAsset(...get("/t.js", { "accept-encoding": "gzip, deflate, br" }), assets))!;
    expect(r.status).toBe(200);
    expect(await bytes(r)).toEqual(new Uint8Array(files["/z/t.js.br"]!.body));
    expect(Object.fromEntries(r.headers)).toMatchObject({
      "content-encoding": "br", vary: "Accept-Encoding", "content-type": "text/javascript; charset=utf-8",
      "access-control-allow-origin": "*", "x-content-type-options": "nosniff", "cache-control": ALIAS_CACHE, etag: '"t-br"',
    });
    // the binding is asked afresh: it never sees the visitor's Accept-Encoding
    expect(asked.every((q) => !q.headers.has("accept-encoding"))).toBe(true);
  });

  it("/a/<hash>.js gets the immutable cache", async () => {
    const { assets } = binding();
    const r = (await serveAsset(...get(HASH, { "accept-encoding": "br" }), assets))!;
    expect(r.headers.get("content-encoding")).toBe("br");
    expect(r.headers.get("cache-control")).toBe(IMMUTABLE_CACHE);
    expect(await bytes(r)).toEqual(new Uint8Array(files[`/z${HASH}.br`]!.body));
  });

  it("gzip when br isn't taken", async () => {
    const { assets } = binding();
    const r = (await serveAsset(...get("/t.js", { "accept-encoding": "gzip, br;q=0" }), assets))!;
    expect(r.headers.get("content-encoding")).toBe("gzip");
    expect(await bytes(r)).toEqual(new Uint8Array(files["/z/t.js.gz"]!.body));
  });

  it("the visitor's own Accept-Encoding when Cloudflare replaced the header (cf.clientAcceptEncoding)", async () => {
    const { assets } = binding();
    const as = (client: string) => {
      const [req, url] = get("/t.js", { "accept-encoding": "gzip, br" });
      return [Object.assign(req, { cf: { clientAcceptEncoding: client } }), url] as const;
    };
    expect((await serveAsset(...as("gzip, deflate"), assets))!.headers.get("content-encoding")).toBe("gzip");
    expect((await serveAsset(...as("identity"), assets))!.headers.get("content-encoding")).toBeNull();
  });

  it("no Accept-Encoding: the plain file, with the same CORS and cache headers", async () => {
    const { assets } = binding();
    const r = (await serveAsset(...get("/t.js"), assets))!;
    expect(r.status).toBe(200);
    expect(r.headers.get("content-encoding")).toBeNull();
    expect(new TextDecoder().decode(await bytes(r))).toBe(plain);
    expect(Object.fromEntries(r.headers)).toMatchObject({
      "access-control-allow-origin": "*", "x-content-type-options": "nosniff", "cache-control": ALIAS_CACHE, etag: '"t-plain"',
    });
  });

  it("an earlier release's /a/ file without a /z/ copy is passed through, with CORS and the immutable cache", async () => {
    const { assets } = binding();
    const r = (await serveAsset(...get(OLD, { "accept-encoding": "br, gzip" }), assets))!;
    expect(r.status).toBe(200);
    expect(r.headers.get("content-encoding")).toBeNull();
    expect(new TextDecoder().decode(await bytes(r))).toBe("/*old*/");
    expect(Object.fromEntries(r.headers)).toMatchObject({ "access-control-allow-origin": "*", "x-content-type-options": "nosniff", "cache-control": IMMUTABLE_CACHE });
  });

  it("an /a/ name nobody released stays a 404, never cached for a year", async () => {
    const { assets } = binding();
    const r = (await serveAsset(...get("/a/nothere-ijklmnopqrstuvwxyz012345.js", { "accept-encoding": "br" }), assets))!;
    expect(r.status).toBe(404);
    expect(r.headers.get("cache-control")).not.toBe(IMMUTABLE_CACHE);
  });

  it("/z/t.js.br asked directly: 404", async () => {
    const { assets, asked } = binding();
    const r = (await serveAsset(...get("/z/t.js.br", { "accept-encoding": "br" }), assets))!;
    expect(r.status).toBe(404);
    expect(r.headers.get("content-encoding")).toBeNull();
    expect(asked).toHaveLength(0);
  });

  it("If-None-Match equal to the copy's ETag: 304, no body", async () => {
    const { assets } = binding();
    const etag = (await serveAsset(...get("/t.js", { "accept-encoding": "br" }), assets))!.headers.get("etag")!;
    const r = (await serveAsset(...get("/t.js", { "accept-encoding": "br", "if-none-match": etag }), assets))!;
    expect(r.status).toBe(304);
    expect(r.body).toBeNull();
    expect(Object.fromEntries(r.headers)).toMatchObject({ etag, vary: "Accept-Encoding", "cache-control": ALIAS_CACHE, "access-control-allow-origin": "*" });
    // weakened on the way, it still matches
    expect((await serveAsset(...get("/t.js", { "accept-encoding": "br", "if-none-match": `W/${etag}` }), assets))!.status).toBe(304);
    // another encoding is another representation: neither the br ETag nor the plain file's matches the gzip copy
    for (const inm of [etag, '"t-plain"']) expect((await serveAsset(...get("/t.js", { "accept-encoding": "gzip", "if-none-match": inm }), assets))!.status).toBe(200);
    // and the plain file's own ETag still gets its 304 without an encoding
    expect((await serveAsset(...get("/t.js", { "if-none-match": '"t-plain"' }), assets))!.status).toBe(304);
  });

  it("/e, /c and /: null", async () => {
    const { assets, asked } = binding();
    for (const p of ["/e", "/c", "/"]) expect(await serveAsset(...get(p), assets)).toBeNull();
    expect(asked).toHaveLength(0);
  });
});

describe("wrangler.toml: every tracker file reaches the Worker first", () => {
  it("lists each served alias in run_worker_first, so its verified z/ copy is what goes out", async () => {
    const { FILES } = await import("../../../packages/tracker/served.mjs");
    const toml = readFileSync(new URL("../wrangler.toml", import.meta.url).pathname, "utf8");
    const first = JSON.parse(/^run_worker_first = (\[.*\])$/m.exec(toml)![1]!) as string[];
    for (const f of FILES) expect(first, f).toContain(`/${f}`);
  });
});
