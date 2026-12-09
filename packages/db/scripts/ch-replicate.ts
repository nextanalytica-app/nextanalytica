/**
 * `pnpm --filter @nextanalytica/db ch-replicate <ClickHouse URL with the database, as the owner>`: converts an install's
 * plain tables to replicated ones (src/ch-replicate.ts). Run it with the ingest and the worker stopped, as docs/RUNBOOK.md
 * "ClickHouse as a one-node cluster" says. Prints each table and its rows; exits 1 on the first error, with nothing of
 * that table swapped.
 */
import { readFileSync } from "node:fs";
import { replicate } from "../src/ch-replicate.ts";

const target = process.argv[2];
if (!target) { console.error("usage: ch-replicate <http://user:password@host:8123/database>"); process.exit(1); }
const u = new URL(target), db = u.pathname.slice(1);
if (!/^\w+$/.test(db)) { console.error("ch-replicate: the URL must name the database"); process.exit(1); }
const auth = `Basic ${btoa(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`)}`;
const post = async (query: string) => {
  const q = new URL(u.origin); q.searchParams.set("database", db);
  const res = await fetch(q, { method: "POST", body: query, headers: { Authorization: auth } });
  const text = await res.text();
  if (!res.ok) throw new Error(`ClickHouse: ${text.slice(0, 400)}`);
  return text;
};
const schema = readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n")
  .filter(st => st.split("\n").some(l => l.trim() && !l.startsWith("--")));

try {
  const { converted } = await replicate(
    { send: async q => { await post(q); }, list: async q => (await post(q)).trim().split("\n").filter(Boolean) },
    db, { schema, log: line => console.log(line) });
  console.log(`${db}: ${converted.length} tables replicated${converted.length ? "; the old ones are kept as <table>_old" : ", nothing to do"}`);
} catch (e) {
  console.error(`ch-replicate: ${(e as Error).message}`);
  process.exit(1);
}
