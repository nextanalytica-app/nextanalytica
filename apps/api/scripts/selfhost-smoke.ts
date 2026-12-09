/**
 * The self-host smoke test's first step (scripts/selfhost.sh smoke), run in the api container with its settings:
 *
 *   node_modules/.bin/tsx scripts/selfhost-smoke.ts
 *
 * Makes or reuses the reserved member's project (src/selfhost.ts) and prints four lines, project_id=, pixel_key=,
 * server_key= and agent_key=, to stdout only: the keys are secrets, so nothing of them goes to a log. The project's keys
 * go to capture through its admin door (EDGE_ADMIN_URL, EDGE_ADMIN_TOKEN); without that door it stops, never keeping
 * them in memory where capture can't see them.
 */
import pg from "pg";
import { Auth } from "@nextanalytica/auth";
import { mailerFromEnv } from "@nextanalytica/auth/mailers";
import { workerEdgeKeys } from "@nextanalytica/platform/edge-keys";
import { Projects } from "../src/projects.ts";
import { smokeBootstrap } from "../src/selfhost.ts";

const fail = (message: string) => { process.stderr.write(`selfhost-smoke: ${message}\n`); process.exit(1); };
const { EDGE_ADMIN_URL, EDGE_ADMIN_TOKEN, PG_GLOBAL_URL, PG_EU_URL, PUBLIC_URL } = process.env;
if (!EDGE_ADMIN_URL || !EDGE_ADMIN_TOKEN) fail("EDGE_ADMIN_URL and EDGE_ADMIN_TOKEN are needed");
if (!PG_GLOBAL_URL || !PG_EU_URL || !PUBLIC_URL) fail("PG_GLOBAL_URL, PG_EU_URL and PUBLIC_URL are needed");

const global = new pg.Pool({ connectionString: PG_GLOBAL_URL, max: 2 }), eu = new pg.Pool({ connectionString: PG_EU_URL, max: 2 });
try {
  const publicUrl = new URL(PUBLIC_URL!), mailer = mailerFromEnv();
  const edge = workerEdgeKeys({ url: EDGE_ADMIN_URL!, token: EDGE_ADMIN_TOKEN! });
  const auth = new Auth(global, { publicUrl, mailer });
  const projects = new Projects({ global, regions: { eu }, edge, mailer, publicUrl });
  const r = await smokeBootstrap({ auth, projects, global });
  process.stdout.write(`project_id=${r.projectId}\npixel_key=${r.pixelKey}\nserver_key=${r.serverKey}\nagent_key=${r.agentKey}\n`);
} catch (e) {
  process.exitCode = 1;
  process.stderr.write(`selfhost-smoke: ${(e as Error).message}\n`);
} finally {
  await global.end(); await eu.end();
}
