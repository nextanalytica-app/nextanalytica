/**
 * The alpha's onboarding funnel, printed for the team: `pnpm --filter @nextanalytica/api funnel [--since 2026-11-01]`.
 * Reads the same databases the API uses (PG_GLOBAL_URL, PG_EU_URL, PG_US_URL). Read only.
 */
import pg from "pg";
import { onboardingFunnel, regionFacts } from "../src/funnel.ts";

const env = (k: string, d: string) => process.env[k] ?? d;
const i = process.argv.indexOf("--since");
const since = i > 0 ? new Date(process.argv[i + 1]!) : undefined;
const global = new pg.Pool({ connectionString: env("PG_GLOBAL_URL", "postgres://na:dev-only@127.0.0.1:15432/na_global") });
const regions = { eu: new pg.Pool({ connectionString: env("PG_EU_URL", "postgres://na:dev-only@127.0.0.1:15432/na_eu") }), us: new pg.Pool({ connectionString: env("PG_US_URL", "postgres://na:dev-only@127.0.0.1:15432/na_us") }) };
const f = await onboardingFunnel(global, await Promise.all(Object.values(regions).map(regionFacts)), { since });
console.log(`${f.members} members${since ? ` since ${since.toISOString().slice(0, 10)}` : ""}; median hours to the first answer: ${f.median_hours_to_first_answer ?? "none yet"}`);
console.table(f.steps);
if (f.clients.length) console.table(f.clients);
console.table(f.people.filter(p => p.step !== "agent_answered").map(p => ({ email: p.email, since: p.since.slice(0, 10), stuck_at: p.step })));
await global.end(); await Promise.all(Object.values(regions).map(r => r.end()));
