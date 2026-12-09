/**
 * The self-host smoke test's bootstrap (scripts/selfhost.sh smoke, run by scripts/selfhost-smoke.ts in the api
 * container): the reserved member (SMOKE_EMAIL, who never gets a sign-in link) and its one project, made once and reused,
 * live and verified at the edge so its events are stored. Each run replaces the project's server key and the member's
 * read-only agent key, so only the newest of each works.
 */
import type pg from "pg";
import { SMOKE_EMAIL, type Auth } from "@nextanalytica/auth";
import { createAgentKey, listAgentKeys, revokeAgentKey } from "@nextanalytica/auth/agentkeys";
import type { Projects } from "./projects.ts";

export const SMOKE_DOMAIN = "smoke.selfhost.invalid";
export const SMOKE_NAME = "Self-host smoke test";

export async function smokeBootstrap(o: { auth: Auth; projects: Projects; global: pg.Pool }): Promise<{ projectId: string; pixelKey: string; serverKey: string; agentKey: string }> {
  const memberId = await o.auth.memberFor(SMOKE_EMAIL);
  const found = (await o.projects.list(memberId)).find(p => p.domain === SMOKE_DOMAIN);
  const projectId = found?.id ?? (await o.projects.create(memberId, { domain: SMOKE_DOMAIN, name: SMOKE_NAME, region: "eu", tz: "UTC" })).id;
  const pixelKey = (await o.projects.get(memberId, projectId)).token;
  await o.projects.verifyFromEdge(pixelKey, SMOKE_DOMAIN);
  await o.projects.goLive(memberId, projectId);
  const serverKey = (await o.projects.newServerKey(memberId, projectId, { replace: true })).key;
  for (const k of await listAgentKeys(o.global, memberId)) if (k.name === SMOKE_NAME) await revokeAgentKey(o.global, memberId, k.id);
  const agentKey = (await createAgentKey(o.global, memberId, SMOKE_NAME, "read")).key;
  return { projectId, pixelKey, serverKey, agentKey };
}
