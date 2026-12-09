/** Types for scripts/edge-deploy-guard.mjs. */
export function decide(env: Record<string, string | undefined>, dist: string): { ok: true; warn: string } | { ok: false; why: string };
