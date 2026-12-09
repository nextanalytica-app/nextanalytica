import { AwsClient } from "aws4fetch";

/**
 * Object storage: files by key in one bucket, S3's API (SeaweedFS in the local stack, any S3 in
 * production). The archive's Parquet files and page snapshots live here. Path-style addresses, so
 * a local endpoint without DNS works. The bucket is made on first use when it's missing.
 */
export interface ObjectStore {
  readonly bucket: string;
  put(key: string, body: Uint8Array | string, type?: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  /** Every key under a prefix, in key order. */
  list(prefix: string): Promise<string[]>;
  delete(key: string): Promise<void>;
  ensureBucket(): Promise<void>;
}

const bytes = (b: Uint8Array | string) => (typeof b === "string" ? new TextEncoder().encode(b) : b);

export class MemoryObjects implements ObjectStore {
  readonly files = new Map<string, { body: Uint8Array; type: string }>();
  constructor(readonly bucket = "memory") {}
  async put(key: string, body: Uint8Array | string, type = "application/octet-stream") { this.files.set(key, { body: bytes(body), type }); }
  async get(key: string) { return this.files.get(key)?.body ?? null; }
  async list(prefix: string) { return [...this.files.keys()].filter((k) => k.startsWith(prefix)).sort(); }
  async delete(key: string) { this.files.delete(key); }
  async ensureBucket() {}
}

export type S3Config = { endpoint: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string };

/** The S3 settings from the environment: S3_ENDPOINT, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY and a bucket. */
export function s3From(env: Record<string, string | undefined>, bucket: string | undefined): S3Config | null {
  if (!env.S3_ENDPOINT || !env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY || !bucket) return null;
  return { endpoint: env.S3_ENDPOINT.replace(/\/$/, ""), region: env.S3_REGION ?? "us-east-1", bucket, accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY };
}

/**
 * `existingBucket`: the bucket is made by its owner and the key may only write objects in it (the status
 * page's bucket on another provider), so writing never tries to look at or make the bucket.
 */
export function s3Objects(c: S3Config, f: typeof fetch = fetch, opts: { existingBucket?: boolean } = {}): ObjectStore {
  const aws = new AwsClient({ accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, region: c.region, service: "s3", retries: 2 });
  const url = (key = "") => `${c.endpoint}/${c.bucket}${key ? `/${key.split("/").map(encodeURIComponent).join("/")}` : ""}`;
  const call = async (u: string, init: RequestInit = {}) => f(await aws.sign(u, init) as Request);
  const must = async (r: Response, what: string) => { if (!r.ok) throw new Error(`${what}: object storage answered ${r.status} ${(await r.text()).slice(0, 200)}`); return r; };
  let ready: Promise<void> | null = null;
  const store: ObjectStore = {
    bucket: c.bucket,
    async ensureBucket() {
      ready ??= (async () => {
        const head = await call(url(), { method: "HEAD" });
        if (head.ok) return;
        await must(await call(url(), { method: "PUT" }), "make the bucket");
      })().catch((e) => { ready = null; throw e; });
      return ready;
    },
    async put(key, body, type = "application/octet-stream") {
      if (!opts.existingBucket) await store.ensureBucket();
      await must(await call(url(key), { method: "PUT", body: bytes(body) as never, headers: { "content-type": type } }), `put ${key}`);
    },
    async get(key) {
      const r = await call(url(key));
      if (r.status === 404) return null;
      return new Uint8Array(await (await must(r, `get ${key}`)).arrayBuffer());
    },
    async list(prefix) {
      const keys: string[] = [];
      let token = "";
      for (let i = 0; i < 10_000; i++) {
        const q = new URLSearchParams({ "list-type": "2", prefix, ...(token ? { "continuation-token": token } : {}) });
        const r = await call(`${url()}?${q}`);
        if (r.status === 404) return [];
        const xml = await (await must(r, `list ${prefix}`)).text();
        for (const m of xml.matchAll(/<Key>([^<]*)<\/Key>/g)) keys.push(m[1]!.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'"));
        token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? (xml.match(/<NextContinuationToken>([^<]*)<\/NextContinuationToken>/)?.[1] ?? "") : "";
        if (!token) break;
      }
      return keys.sort();
    },
    async delete(key) {
      const r = await call(url(key), { method: "DELETE" });
      if (r.status !== 404) await must(r, `delete ${key}`);
    },
  };
  return store;
}
