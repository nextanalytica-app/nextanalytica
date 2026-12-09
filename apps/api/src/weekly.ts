/**
 * The weekly email's settings (owner decision 2026-11-30; the worker sends it, apps/worker/src/weekly): each member's
 * own switch and language for a project, in the Agent window, and the email's unsubscribe link. The link works
 * without signing in, so it carries a token for one project and one member (@nextanalytica/auth/unsubscribe); it can
 * only turn that member's email off.
 */
import { checkUnsubscribe, type SigningKey } from "@nextanalytica/auth/unsubscribe";
import { onByDefault, projectLang, WEEKLY_LANGS, type WeeklyLang } from "@nextanalytica/core/weekly-email";
import { no, type Projects } from "./projects.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Choice = { subscribed: boolean; lang: WeeklyLang | null };

export class WeeklyEmail {
  constructor(readonly projects: Projects, readonly key: SigningKey) {}

  /** Yours on this project: on or off, its default by your role, your language and the project's, and its time zone (Monday 08:00 there). */
  async get(memberId: string, projectId: string) {
    const a = await this.projects.access(memberId, projectId), db = this.projects.db(a.region, projectId);
    const p = (await db.query<{ tz: string; domain: string | null }>("SELECT tz, domain FROM project WHERE id = $1", [projectId])).rows[0] ?? no(404, "No such project.");
    const c = (await db.query<Choice>("SELECT subscribed, lang FROM weekly_email_choice WHERE project_id = $1 AND member_id = $2", [projectId, memberId])).rows[0];
    return { on: c?.subscribed ?? onByDefault(a.role), default_on: onByDefault(a.role), lang: c?.lang ?? null, project_lang: projectLang(p), tz: p.tz };
  }

  /** Turn it on or off for yourself, or pick its language (null: the project's). */
  async set(memberId: string, projectId: string, body: { on?: unknown; lang?: unknown }) {
    if (body.on !== undefined && typeof body.on !== "boolean") no(400, "Say on: true or false.");
    if (body.lang !== undefined && body.lang !== null && !WEEKLY_LANGS.includes(body.lang as WeeklyLang)) no(400, `Say lang: ${WEEKLY_LANGS.join(" or ")}, or null for the project's.`);
    if (body.on === undefined && body.lang === undefined) no(400, "Say on, lang or both.");
    const now = await this.get(memberId, projectId);
    const a = await this.projects.access(memberId, projectId);
    await this.projects.db(a.region, projectId).query(
      `INSERT INTO weekly_email_choice (project_id, member_id, subscribed, lang) VALUES ($1, $2, $3, $4)
       ON CONFLICT (project_id, member_id) DO UPDATE SET subscribed = EXCLUDED.subscribed, lang = EXCLUDED.lang, updated_at = now()`,
      [projectId, memberId, body.on ?? now.on, body.lang === undefined ? now.lang : body.lang]);
    return this.get(memberId, projectId);
  }

  /** The link's project, when its token is good: its name to show. Null for anything else. */
  async peek(projectId: string, memberId: string, token: string): Promise<{ label: string; region: "eu" | "us" } | null> {
    if (!UUID.test(projectId) || !UUID.test(memberId) || !checkUnsubscribe(this.key, projectId, memberId, token)) return null;
    const r = (await this.projects.o.global.query<{ label: string; region: "eu" | "us" }>(
      "SELECT coalesce(domain, name) AS label, region FROM project_registry WHERE project_id = $1", [projectId])).rows[0];
    return r && this.projects.o.regions[r.region] ? r : null;
  }

  /** The link's button, or a mail provider's one-click: this member's email for this project, off. Their language stays. */
  async unsubscribe(projectId: string, memberId: string, token: string) {
    const r = await this.peek(projectId, memberId, token);
    if (!r) return null;
    await this.projects.db(r.region, projectId).query(
      `INSERT INTO weekly_email_choice (project_id, member_id, subscribed) VALUES ($1, $2, false)
       ON CONFLICT (project_id, member_id) DO UPDATE SET subscribed = false, updated_at = now()`, [projectId, memberId]);
    return r;
  }
}
