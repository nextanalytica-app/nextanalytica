/** The tag check's last reading per domain (regional `0012_health_check.sql`, BACKLOG E4.2). */
import type { SiteCheck } from "@nextanalytica/platform/sitecheck";
import type { Db } from "./scope.ts";

type Q = Pick<Db, "query">;
export interface Health extends SiteCheck { domain: string; checkedAt: string }

export async function saveCheck(db: Q, projectId: string, domain: string, c: SiteCheck, at = new Date()) {
  await db.query(
    `INSERT INTO health_check (project_id, domain, checked_at, reachable, tag_in_html, key_ok, csp_fixes, error) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (project_id, domain) DO UPDATE SET checked_at = EXCLUDED.checked_at, reachable = EXCLUDED.reachable, tag_in_html = EXCLUDED.tag_in_html,
       key_ok = EXCLUDED.key_ok, csp_fixes = EXCLUDED.csp_fixes, error = EXCLUDED.error`,
    [projectId, domain, at, c.reachable, c.tagInHtml, c.keyOk, c.cspFixes, c.error]);
}

export async function healthOf(db: Q, projectId: string): Promise<Health[]> {
  return (await db.query<{ domain: string; checked_at: Date; reachable: boolean; tag_in_html: boolean; key_ok: boolean; csp_fixes: string[]; error: string | null }>(
    "SELECT domain, checked_at, reachable, tag_in_html, key_ok, csp_fixes, error FROM health_check WHERE project_id = $1 ORDER BY domain", [projectId])).rows
    .map(r => ({ domain: r.domain, checkedAt: r.checked_at.toISOString(), reachable: r.reachable, tagInHtml: r.tag_in_html, keyOk: r.key_ok, cspFixes: r.csp_fixes, error: r.error }));
}
