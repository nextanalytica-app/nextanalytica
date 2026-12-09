/**
 * The self-host's capture service (`node_modules/.bin/tsx src/node-main.ts` in apps/edge): the Worker's fetch under
 * node:http (node.ts), its key list in the global Postgres (kv-pg.ts), its batches to the Kafka REST proxy. No rate-limit
 * bindings (the Worker's in-memory ceilings apply), no mail binding, no `cf` object.
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { pgKv } from "./kv-pg";
import { captureEnv, captureServer, stopCapture, timedFetch } from "./node";

// Every call the Worker makes from this process (Kafka REST, the verify report) ends within 10 s.
globalThis.fetch = timedFetch(globalThis.fetch, 10_000);

const port = Number(process.env.PORT ?? "8080");
const dist = process.env.TRACKER_DIST ?? resolve(dirname(fileURLToPath(import.meta.url)), "../../../packages/tracker/dist");
let pool: pg.Pool | undefined;
const env = captureEnv(process.env, (connectionString) => pgKv(pool = new pg.Pool({ connectionString, max: 5 })), dist);
if (typeof env === "string") { console.error(`capture can't start: ${env} is not set`); process.exit(1); }

const capture = captureServer({ env, dist });
capture.server.listen(port, () => console.log(JSON.stringify({ level: "info", msg: "capture listening", port })));

// Deliveries retry for about 25 s (delivery.ts), so a stop waits up to 30 s for them before the pool closes.
process.once("SIGTERM", () => { void stopCapture(capture, async () => { await pool?.end(); }).finally(() => process.exit(0)); });
