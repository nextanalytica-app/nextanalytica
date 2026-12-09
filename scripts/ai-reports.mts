/**
 * Reads the sites in apps/web/src/docs/gen/ai-reports.ts (REPORT_SITES) with the AI visibility check (apps/api
 * aicheck.ts) and writes what it found to apps/web/src/docs/gen/ai-reports.json, for their report pages
 * (/tools/ai-visibility-check/<domain>). No AI model is asked anything: it reads robots.txt, the home page and a few
 * files, the same way the free checker does. One site at a time, a second apart.
 *
 *   pnpm --filter @nextanalytica/api exec tsx ../../scripts/ai-reports.mts [--via https://nextanalytica.app] [domain …]
 *
 * With domains, only those are read again and the others kept. With --via, the live checker reads them, from our
 * server, as the reports say: the same result a visitor gets there, wherever this runs (a site such as wix.com sends a
 * visitor to its own country's address). It allows 10 checks in 10 minutes, so this waits a minute after every tenth.
 */
import { readFile, writeFile } from "node:fs/promises";
import { request } from "node:https";
import type { LookupFunction } from "node:net";
import { publicLookup, type Page } from "../packages/platform/src/sitecheck.ts";
import { aiCheck } from "../apps/api/src/aicheck.ts";
import { REPORT_SITES } from "../apps/web/src/docs/gen/ai-report-sites.ts";

const OUT = new URL("../apps/web/src/docs/gen/ai-reports.json", import.meta.url);
type Row = Awaited<ReturnType<typeof aiCheck>> | { domain: string; measuredAt: string; error: string };

/**
 * The check's own fenced reader, asking DNS for IPv4 only: on a network with NAT64 (a phone's hotspot) every IPv6 answer
 * is in 64:ff9b::/96, which the fence refuses as not public. Still every address through publicLookup.
 */
const lookup4: LookupFunction = (host, options, cb) => publicLookup(host, { ...options, family: 4 }, cb);
const read = (url: URL, ua: string) => new Promise<Page>((resolve, reject) => {
  const req = request(url, { lookup: lookup4, timeout: 8_000, maxHeaderSize: 65_536, headers: { "user-agent": ua, accept: "text/html,text/plain,*/*" } }, res => {
    const chunks: Buffer[] = []; let size = 0;
    const done = () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8"), url: url.href });
    res.on("data", (c: Buffer) => { size += c.length; if (size > 2_000_000) { res.destroy(); done(); } else chunks.push(c); });
    res.on("end", done);
    res.on("error", reject);
  });
  req.on("timeout", () => req.destroy(new Error("The site didn't answer within 8 seconds.")));
  req.on("error", reject);
  req.end();
});

const old: Row[] = await readFile(OUT, "utf8").then(s => JSON.parse(s) as Row[]).catch(() => []);
const args = process.argv.slice(2);
const via = args.includes("--via") ? args[args.indexOf("--via") + 1]! : "";
const only = args.filter((a, i) => a !== "--via" && args[i - 1] !== "--via");
let asked = 0;
/** The live checker's answer, as its page asks for it. */
async function live(domain: string) {
  if (asked && asked % 10 === 0) await new Promise(r => setTimeout(r, 605_000));
  asked++;
  const res = await fetch(new URL("/api/tools/ai-check", via), { method: "POST", headers: { origin: new URL(via).origin, "content-type": "application/json" }, body: JSON.stringify({ domain }) });
  const body = await res.json() as Awaited<ReturnType<typeof aiCheck>> & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `The checker answered ${res.status}.`);
  return body;
}
const todo = REPORT_SITES.map(s => s.domain).filter(d => !only.length || only.includes(d));
const rows = new Map(old.filter(r => REPORT_SITES.some(s => s.domain === r.domain)).map(r => [r.domain, r]));

for (const domain of todo) {
  try {
    const r = via ? await live(domain) : await aiCheck(domain, { read });
    rows.set(domain, r);
    console.log(domain, `${r.checks.filter(c => c.pass).length}/${r.checks.length}`);
  } catch (e) {
    rows.set(domain, { domain, measuredAt: new Date().toISOString(), error: (e as Error).message });
    console.log(domain, "error:", (e as Error).message);
  }
  await new Promise(r => setTimeout(r, 1000));
}

const sorted = REPORT_SITES.map(s => rows.get(s.domain)).filter(Boolean);
await writeFile(OUT, `${JSON.stringify(sorted, null, 1)}\n`);
console.log(`${sorted.length} sites in ${OUT.pathname}`);
