/**
 * What the MCP tools read and write in Postgres (DATA-ARCHITECTURE §7.12): access from the global layer (who has which
 * role on which project), everything else from the project's region. Every query names the project; a tool never
 * reaches a project its caller has no role on.
 */
import type pg from "pg";
import { asMember, scoped, type Db } from "@nextanalytica/db/scope";
import { uuidv7 } from "@nextanalytica/db/ids";
import { bodyOf, skillBySlug, skillsOf } from "@nextanalytica/db/skills";
import { recordErasure } from "@nextanalytica/db/erasures";
import { deleteSecret, openSecret, putSecret } from "@nextanalytica/db/secrets";
import { callTool, ConnectorError, freshToken, type Clients, type Kept, type McpTool } from "@nextanalytica/platform/mcpclient";
import { catalogueWith, connectorById, NO_CONNECTOR_EXTRAS, type CatalogConnector, type ConnectorExtras } from "@nextanalytica/core/connectors";
import { builtinSkill, skillName } from "@nextanalytica/core/skills";
import { sinceOf, sourceReachOf, type ConversionDef, type HistoryRow, type ProjectContext, type SourceFact } from "@nextanalytica/data";

export type { Role } from "@nextanalytica/core/policy";
import type { Role } from "@nextanalytica/core/policy";
import { scrubText } from "@nextanalytica/platform/logger";

/** Today in a time zone, as YYYY-MM-DD. */
export const todayIn = (tz: string, now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

export interface ProjectRow { id: string; name: string; domain: string | null; tz: string; currency: string; retention_days: number; created_at: Date; verified_at: Date | null; live_at: Date | null; pixel_key: string;
  /** Where its data starts once it moved to a longer history (YYYY-MM-DD); null when it never moved. */
  data_from: string | null }
export interface Loaded { project: ProjectRow; ctx: ProjectContext; defs: (ConversionDef & { label: string; kind: string })[] }

/**
 * Which insights reach a member (§7.9, §7.14), for an insight `i` and the member as `$2`: a finding goes to its
 * skill's owner; a signal goes to whoever has a skill on that uses its rule, and stays quiet for 30 days for someone
 * who marked the same rule and subject "Not a problem".
 */
const VISIBLE = `(i.owner_id = $2 OR (i.kind = 'signal' AND i.owner_id IS NULL
  AND EXISTS (SELECT 1 FROM skill_on o JOIN skill k ON k.id = o.skill_id WHERE o.project_id = i.project_id AND o.member_id = $2 AND k.check_rule = i.rule)
  AND NOT EXISTS (SELECT 1 FROM insight j JOIN insight_state js ON js.insight_id = j.id
    WHERE j.project_id = i.project_id AND j.kind = 'signal' AND j.rule = i.rule AND j.subject = i.subject AND j.id <> i.id
      AND js.member_id = $2 AND js.dismissed_at > now() - interval '30 days')))`;

export class AccessError extends Error {}

export type Region = "eu" | "us";

/**
 * One store for every region (E5.4, E7.1): who has which project comes from the global layer, and each project's own
 * rows from the Postgres of its region, found in `project_registry`. A region this process has no pool for is a plain
 * error, never a read from the wrong place.
 */
export class Store {
  private readonly where = new Map<string, Region>();
  /** The open catalogue with the build's rows (`extras`, ee/'s connector rows and rule). */
  private readonly catalogue: CatalogConnector[];
  constructor(readonly global: pg.Pool, readonly regions: Partial<Record<Region, pg.Pool>>, readonly extras: ConnectorExtras = NO_CONNECTOR_EXTRAS) { this.catalogue = catalogueWith(extras.rows); }

  async projectsOf(memberId: string) {
    const r = await asMember(this.global, memberId).query<{ project_id: string; name: string; domain: string | null; region: Region; role: Role }>( // their own roles (global 0029)
      `SELECT r.project_id, r.name, r.domain, r.region, pr.role FROM project_role pr JOIN project_registry r USING (project_id)
       WHERE pr.member_id = $1 ORDER BY r.name`, [memberId]);
    for (const x of r.rows) this.where.set(x.project_id, x.region);
    return r.rows;
  }

  /**
   * Whether this person's agent should still be told how to set up: they have no project, or none is live and none has
   * been seen by the setup notes. Cost: one global query, then one small regional query per project until one counts
   * (a person who is set up usually pays one).
   */
  async needsSetup(memberId: string): Promise<boolean> {
    let unknown = false;
    for (const x of await this.projectsOf(memberId)) {
      try {
        const r = await (await this.db(x.project_id)).query<{ done: boolean }>(
          "SELECT (live_at IS NOT NULL OR EXISTS (SELECT 1 FROM setup_seen WHERE project_id = $1)) AS done FROM project WHERE id = $1", [x.project_id]);
        if (r.rows[0]?.done) return false;
      } catch (e) { // a region this server can't reach: the advice is never worth failing the call; unknown is not "needs setup"
        if (!unknown) console.error(JSON.stringify({ level: "error", msg: "mcp: needsSetup could not read a project", error: scrubText((e as Error)?.message ?? String(e)) }));
        unknown = true;
      }
    }
    return !unknown;
  }

  /** The project an agent names, by id, domain or name (a new project has no domain yet), if the caller has a role on it. */
  async resolve(memberId: string, project: string): Promise<{ id: string; role: Role; region: Region }> {
    const p = project.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    const mine = await this.projectsOf(memberId);
    // an id first, then an exact domain, then a name; a name two of the member's projects share is never guessed
    const named = mine.filter(x => x.name.toLowerCase() === project.trim().toLowerCase());
    const hit = mine.find(x => x.project_id === project) ?? mine.find(x => x.domain === p) ?? (named.length === 1 ? named[0] : undefined);
    if (!hit && named.length > 1) throw new AccessError(`More than one of your projects is named "${project}": ${named.map(x => `${x.name} (${x.project_id})`).join(", ")}. Use the id.`);
    if (!hit) throw new AccessError(`No project "${project}" you have access to.` + (mine.length ? ` Yours: ${mine.map(x => x.domain ?? x.name).join(", ")}.` : ""));
    return { id: hit.project_id, role: hit.role, region: hit.region };
  }

  /** The region a project's data lives in. */
  async regionOf(projectId: string): Promise<Region> {
    const known = this.where.get(projectId);
    if (known) return known;
    const r = (await this.global.query<{ region: Region }>("SELECT region FROM project_registry WHERE project_id = $1", [projectId])).rows[0];
    if (!r) throw new AccessError("No such project.");
    this.where.set(projectId, r.region);
    return r.region;
  }

  /** The Postgres of a project's region, scoped to that project: row-level security shows nothing else (E2.5). */
  async db(projectId: string): Promise<Db> {
    const region = await this.regionOf(projectId);
    const pool = this.regions[region];
    if (!pool) throw new AccessError(`This project's data is in the ${region.toUpperCase()} region, which this server can't reach yet.`);
    return scoped(pool, projectId);
  }

  /** The project's extra domains (subdomains and others), each verified on its own by the tag. */
  async domains(projectId: string): Promise<{ domain: string; verified_at: Date | null }[]> {
    return (await (await this.db(projectId)).query<{ domain: string; verified_at: Date | null }>("SELECT domain, verified_at FROM project_domain WHERE project_id = $1 ORDER BY domain", [projectId])).rows;
  }

  /** The project's registered mobile apps; verified once a release build has been seen. */
  async apps(projectId: string): Promise<{ platform: "ios" | "android"; app_id: string; verified_at: Date | null }[]> {
    return (await (await this.db(projectId)).query<{ platform: "ios" | "android"; app_id: string; verified_at: Date | null }>("SELECT platform, app_id, verified_at FROM project_app WHERE project_id = $1 ORDER BY created_at, app_id", [projectId])).rows;
  }

  /** What the setup notes have seen the app send, a row per host and source (written by the App API; this role only reads). */
  async setupSeen(projectId: string): Promise<{ host: string; source: string; kinds: string[]; last_seen: string }[]> {
    return (await (await this.db(projectId)).query<{ host: string; source: string; kinds: string[]; last_seen: Date }>(
      "SELECT host, source, kinds, last_seen_at AS last_seen FROM setup_seen WHERE project_id = $1 ORDER BY last_seen_at DESC", [projectId])).rows
      .map(x => ({ ...x, last_seen: x.last_seen.toISOString() }));
  }

  /** What the browser saw on development hosts in the window (written by the App API; this role only reads), newest first. */
  async devSignals(projectId: string, o: { host?: string; sinceMinutes: number }): Promise<{ host: string; path: string; kind: string; text: string; count: number; last_seen: string }[]> {
    return (await (await this.db(projectId)).query<{ host: string; path: string; kind: string; text: string; count: number; last_seen: Date }>(
      `SELECT host, path, kind, text, count, last_seen_at AS last_seen FROM dev_signal
       WHERE project_id = $1 AND last_seen_at > now() - make_interval(mins => $2) AND ($3::text IS NULL OR host = $3)
       ORDER BY last_seen_at DESC LIMIT 200`, [projectId, o.sinceMinutes, o.host ?? null])).rows
      .map(x => ({ ...x, last_seen: x.last_seen.toISOString() }));
  }

  /**
   * The release markers check_release reads over the last `days` (written by the App API; this role only reads), and
   * the newest one before them, which labels the window's first events without a release. The newest 500 at most.
   */
  async releaseMarkers(projectId: string, days: number): Promise<{ at: string; release: string | null }[]> {
    return (await (await this.db(projectId)).query<{ at: Date; release: string | null }>(
      `SELECT at, release FROM release_marker
       WHERE project_id = $1 AND at >= (SELECT coalesce(max(at), '-infinity') FROM release_marker WHERE project_id = $1 AND at < now() - make_interval(days => $2))
       ORDER BY at DESC LIMIT 500`, [projectId, days])).rows
      .map(x => ({ at: x.at.toISOString(), release: x.release }));
  }

  async load(projectId: string, now = new Date()): Promise<Loaded> {
    const p = (await (await this.db(projectId)).query<ProjectRow>("SELECT id, name, domain, tz, currency, retention_days, created_at, verified_at, live_at, pixel_key, to_char(data_from, 'YYYY-MM-DD') AS data_from FROM project WHERE id = $1", [projectId])).rows[0];
    if (!p) throw new AccessError("No such project.");
    const defs = (await (await this.db(projectId)).query<{ key: string; label: string; kind: string; rule: ConversionDef["rule"]; value: ConversionDef["value"] | null; created_at: Date }>(
      "SELECT key, label, kind, rule, value, created_at FROM conversion_def WHERE project_id = $1 ORDER BY key", [projectId])).rows
      .map(r => ({ key: r.key, label: r.label, kind: r.kind, rule: r.rule, value: r.value ?? undefined, since: r.created_at.toISOString() }));
    // how far GA4's and Search Console's imported history reaches: their metrics may ask back that far
    const history = (await (await this.db(projectId)).query<HistoryRow>(
      "SELECT kind, history_status, to_char(history_reached, 'YYYY-MM-DD') AS history_reached, choice, history_choice FROM source WHERE project_id = $1 AND kind IN ('ga4', 'gsc') AND status <> 'disconnected'", [projectId])).rows;
    // link_campaign's links, for ROAS by campaign and describe_data's campaign gaps
    const campaignLinks = (await (await this.db(projectId)).query<{ source: string; campaign_id: string; utm_campaign: string }>(
      "SELECT s.kind AS source, l.campaign_id, l.utm_campaign FROM campaign_link l JOIN source s ON s.id = l.source_id WHERE l.project_id = $1", [projectId])).rows;
    return { project: p, defs, ctx: { projectId, campaignLinks, today: todayIn(p.tz, now), keepDays: p.retention_days, conversions: defs.map(d => d.key), conversionDefs: defs, currency: p.currency, since: sinceOf(p.tz, p.created_at, p.data_from), sourceReach: sourceReachOf(history) } };
  }

  async sources(projectId: string): Promise<SourceFact[]> {
    const r = await (await this.db(projectId)).query<{ kind: string; status: string; last_success_at: Date | null; last_complete_day: string | null; last_error: string | null; h_status: string | null; h_from: string | null; h_target: string | null; h_switched: boolean }>(
      `SELECT s.kind, s.status, y.last_success_at, to_char(y.last_complete_day, 'YYYY-MM-DD') AS last_complete_day, y.last_error,
         s.history_status AS h_status, to_char(s.history_reached, 'YYYY-MM-DD') AS h_from, to_char(s.history_target, 'YYYY-MM-DD') AS h_target,
         s.history_choice IS DISTINCT FROM s.choice AND s.history_reached IS NOT NULL AS h_switched
       FROM source s LEFT JOIN source_sync y ON y.source_id = s.id WHERE s.project_id = $1
       ORDER BY s.kind, s.status = 'disconnected', s.connected_at DESC`, [projectId]);
    // GA4 and Search Console import their history (NULL is pending; another property chosen starts over); the other
    // sources have none. The connection in use comes first of its kind.
    return r.rows.map(({ h_status, h_from, h_target, h_switched, ...x }) => ({ ...x, last_success_at: x.last_success_at?.toISOString() ?? null,
      ...(x.kind === "ga4" || x.kind === "gsc" ? { history: h_switched ? { state: "pending" as const, from: null, target: null }
        : { state: h_status === "running" ? "importing" as const : (h_status ?? "pending") as "pending" | "done" | "failed" | "skipped", from: h_from, target: h_target } } : {}) }));
  }

  /** get_context's Postgres part: the five layers, conversions, freshness, the newest unseen insights. */
  async context(projectId: string, memberId: string, l: Loaded) {
    const db = await this.db(projectId);
    const q = <T extends pg.QueryResultRow>(sql: string, args: unknown[]) => db.query<T>(sql, args).then(r => r.rows);
    const [ins, mine, memory, insights, unseen] = await Promise.all([
      q<{ body: string }>("SELECT body FROM project_instructions WHERE project_id = $1", [projectId]),
      q<{ body: string }>("SELECT body FROM my_instructions WHERE project_id = $1 AND member_id = $2", [projectId, memberId]),
      q<{ grp: string; body: string; origin: string; created_by: string; created_at: Date }>(
        "SELECT grp, body, origin, created_by, created_at FROM memory WHERE project_id = $1 AND (valid_until IS NULL OR valid_until >= $2::date) ORDER BY grp = 'business' DESC, created_at DESC LIMIT 50", [projectId, l.ctx.today]),
      q<{ id: string; kind: string; title: string; summary: string; numbers: unknown; last_seen_at: Date }>(
        `SELECT i.id, i.kind, i.title, i.summary, i.numbers, i.last_seen_at FROM insight i
         LEFT JOIN insight_state s ON s.insight_id = i.id AND s.member_id = $2
         WHERE i.project_id = $1 AND i.status = 'open' AND ${VISIBLE} AND s.seen_at IS NULL AND s.dismissed_at IS NULL
         ORDER BY i.last_seen_at DESC LIMIT 10`, [projectId, memberId]),
      q<{ n: string }>(
        `SELECT count(*) AS n FROM insight i LEFT JOIN insight_state s ON s.insight_id = i.id AND s.member_id = $2
         WHERE i.project_id = $1 AND i.status = 'open' AND ${VISIBLE} AND s.seen_at IS NULL AND s.dismissed_at IS NULL`, [projectId, memberId]),
    ]);
    // each note says who wrote it and how, as the Knowledge window shows people: a teammate's note is theirs, not the reader's
    const who = await this.names([...new Set(memory.map(m => m.created_by).filter(id => id !== memberId))]);
    const by = (m: { origin: string; created_by: string }) => m.created_by === memberId
      ? (m.origin === "agent" ? "your agent" : "you")
      : `${who.get(m.created_by) ?? "a former member"}${m.origin === "agent" ? "'s agent" : ""}`;
    const groups = (g: string) => memory.filter(m => m.grp === g).map(m => ({ note: m.body, added: m.created_at.toISOString().slice(0, 10), by: by(m), origin: m.origin }));
    return {
      project_instructions: ins[0]?.body ?? null,
      my_instructions: mine[0]?.body ?? null,
      memory: { business: groups("business"), decisions: groups("decisions"), results: groups("results") },
      new_insights: insights.map(i => ({ ...i, last_seen_at: i.last_seen_at.toISOString() })),
      more_new_insights: Math.max(0, Number(unseen[0]?.n ?? 0) - insights.length),
    };
  }

  async timeline(projectId: string, from: string, to: string) {
    return (await (await this.db(projectId)).query<{ day: string; at: Date; kind: string; title: string; detail: string | null; origin: string }>(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day, at, kind, title, detail, origin FROM timeline_event
       WHERE project_id = $1 AND day BETWEEN $2 AND $3 ORDER BY at`, [projectId, from, to])).rows
      .map(r => ({ ...r, at: r.at.toISOString() }));
  }

  async insights(projectId: string, memberId: string, f: { status?: string; kind?: string; limit?: number }) {
    return (await (await this.db(projectId)).query(
      `SELECT i.id, i.kind, i.rule, i.title, i.summary, i.numbers, i.evidence, i.status, i.first_seen_at, i.last_seen_at, i.occurrences,
              s.seen_at IS NOT NULL AS seen, s.dismissed_at IS NOT NULL AS dismissed
       FROM insight i LEFT JOIN insight_state s ON s.insight_id = i.id AND s.member_id = $2
       WHERE i.project_id = $1 AND ${VISIBLE}
         AND ($3::text IS NULL OR i.status = $3) AND ($4::text IS NULL OR i.kind = $4)
       ORDER BY i.last_seen_at DESC LIMIT $5`, [projectId, memberId, f.status ?? null, f.kind ?? null, f.limit ?? 20])).rows;
  }

  // ---- writes (each one logged by the caller in mcp_call_log)

  /**
   * Replaces the project's conversions. A key that was a click conversion and stays one keeps its `created_at` (a new
   * selector or label doesn't lose the clicks counted so far); any other conversion counts as set now.
   */
  async setConversions(projectId: string, memberId: string, defs: { key: string; label: string; kind: string; rule: { click?: string }; value?: unknown }[], today: string) {
    await (await this.db(projectId)).tx(async c => {
      const was = new Map((await c.query<{ key: string; rule: { click?: string }; created_at: Date }>("SELECT key, rule, created_at FROM conversion_def WHERE project_id = $1", [projectId])).rows.map(r => [r.key, r]));
      await c.query("DELETE FROM conversion_def WHERE project_id = $1", [projectId]);
      for (const d of defs) {
        const old = was.get(d.key);
        await c.query(
          "INSERT INTO conversion_def (project_id, key, label, kind, rule, value, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, coalesce($8, now()))",
          [projectId, d.key, d.label, d.kind, JSON.stringify(d.rule), d.value ? JSON.stringify(d.value) : null, memberId, old?.rule.click && d.rule.click ? old.created_at : null]);
      }
      await c.query(
        "INSERT INTO timeline_event (id, project_id, at, day, kind, title, origin, created_by) VALUES ($1, $2, now(), $3, 'conversion', $4, 'agent', $5)",
        [uuidv7(), projectId, today, `Conversions set: ${defs.map(d => d.label).join(", ")}`.slice(0, 200), memberId]);
    });
  }

  /** The worker counts the project's kept days again (`rebuild_project`); one open job per project, as a time zone change queues. */
  async queueRebuild(projectId: string) {
    await (await this.db(projectId)).query("SELECT queue_rebuild($1)", [projectId]);
  }

  async addNote(projectId: string, memberId: string, n: { day: string; kind: string; title: string; detail?: string }) {
    const id = uuidv7();
    await (await this.db(projectId)).query(
      "INSERT INTO timeline_event (id, project_id, at, day, kind, title, detail, origin, created_by) VALUES ($1, $2, $3::date, $3::date, $4, $5, $6, 'agent', $7)",
      [id, projectId, n.day, n.kind, n.title, n.detail ?? null, memberId]);
    return id;
  }

  /** The project's one main goal (project_goal), or null: what the person wants from the site, and by when. */
  async goal(projectId: string): Promise<{ goal: string; by: string | null; set: string } | null> {
    const r = (await (await this.db(projectId)).query<{ body: string; by_date: string | null; set_at: Date }>(
      "SELECT body, to_char(by_date, 'YYYY-MM-DD') AS by_date, set_at FROM project_goal WHERE project_id = $1", [projectId])).rows[0];
    return r ? { goal: r.body, by: r.by_date, set: r.set_at.toISOString().slice(0, 10) } : null;
  }

  /** How many notes the team's memory has about the business (the report asks about it when there are none). */
  async businessNotes(projectId: string) {
    return Number((await (await this.db(projectId)).query<{ n: string }>("SELECT count(*) AS n FROM memory WHERE project_id = $1 AND grp = 'business'", [projectId])).rows[0]?.n ?? 0);
  }

  /** Whether this member has a built-in skill on (the report offers the weekly check-up when it's off). */
  async skillOn(projectId: string, memberId: string, slug: string) {
    return !!(await (await this.db(projectId)).query(
      "SELECT 1 FROM skill_on o JOIN skill k ON k.id = o.skill_id WHERE o.project_id = $1 AND o.member_id = $2 AND k.slug = $3 AND k.origin = 'builtin'", [projectId, memberId, slug])).rowCount;
  }

  /** Sets the project's goal, in place of the last one. */
  async setGoal(projectId: string, memberId: string, g: { goal: string; by?: string }) {
    await (await this.db(projectId)).query(
      `INSERT INTO project_goal (project_id, body, by_date, set_by, set_at) VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (project_id) DO UPDATE SET body = EXCLUDED.body, by_date = EXCLUDED.by_date, set_by = EXCLUDED.set_by, set_at = now()`,
      [projectId, g.goal, g.by ?? null, memberId]);
  }

  /** The newest open finding of a built-in skill that reaches this member (the weekly check-up's look at the week). */
  async latestFinding(projectId: string, memberId: string, slug: string) {
    const r = (await (await this.db(projectId)).query<{ title: string; summary: string; last_seen_at: Date }>(
      `SELECT i.title, i.summary, i.last_seen_at FROM insight i JOIN skill k ON k.id = i.skill_id
       WHERE i.project_id = $1 AND i.kind = 'finding' AND i.status = 'open' AND k.slug = $3 AND (i.owner_id IS NULL OR i.owner_id = $2)
       ORDER BY i.last_seen_at DESC LIMIT 1`, [projectId, memberId, slug])).rows[0];
    return r ? { title: r.title, summary: r.summary, at: r.last_seen_at.toISOString().slice(0, 10) } : null;
  }

  async remember(projectId: string, memberId: string, m: { body: string; grp: string; insight_id?: string; valid_until?: string }) {
    const id = uuidv7();
    await (await this.db(projectId)).query(
      "INSERT INTO memory (id, project_id, grp, body, origin, created_by, insight_id, valid_until) VALUES ($1, $2, $3, $4, 'agent', $5, $6, $7)",
      [id, projectId, m.grp, m.body, memberId, m.insight_id ?? null, m.valid_until ?? null]);
    return id;
  }

  async markInsight(projectId: string, memberId: string, insightId: string, mark: "seen" | "dismissed") {
    const db = await this.db(projectId);
    const ok = await db.query("SELECT 1 FROM insight WHERE id = $1 AND project_id = $2 AND (owner_id IS NULL OR owner_id = $3)", [insightId, projectId, memberId]);
    if (!ok.rowCount) throw new AccessError("No such insight in this project.");
    await db.query(
      `INSERT INTO insight_state (insight_id, project_id, member_id, seen_at, dismissed_at) VALUES ($1, $3, $2, now(), ${mark === "dismissed" ? "now()" : "NULL"})
       ON CONFLICT (insight_id, member_id) DO UPDATE SET seen_at = coalesce(insight_state.seen_at, now())${mark === "dismissed" ? ", dismissed_at = now()" : ""}`,
      [insightId, memberId, projectId]);
  }

  async linkCampaign(projectId: string, memberId: string, l: { source: string; campaign_id: string; utm_campaign: string }) {
    const db = await this.db(projectId);
    const s = await db.query<{ id: string }>("SELECT id FROM source WHERE project_id = $1 AND kind = $2 ORDER BY connected_at LIMIT 1", [projectId, l.source]);
    if (!s.rows[0]) throw new AccessError(`No ${l.source} source is connected to this project.`);
    await db.query(
      `INSERT INTO campaign_link (project_id, source_id, campaign_id, utm_campaign, how, set_by) VALUES ($1, $2, $3, $4, 'agent', $5)
       ON CONFLICT (project_id, source_id, campaign_id, utm_campaign) DO UPDATE SET how = 'agent', set_by = $5, updated_at = now()`,
      [projectId, s.rows[0].id, l.campaign_id, l.utm_campaign, memberId]);
  }

  // ---- skills (§7.15 layer 4): personal, read-only here; members write and switch them in the Skills window

  private names = async (ids: string[]) => {
    if (!ids.length) return new Map<string, string>();
    const r = await this.global.query<{ id: string; name: string }>("SELECT id, coalesce(nullif(name, ''), email) AS name FROM member WHERE id = ANY($1)", [ids]);
    return new Map(r.rows.map(x => [x.id, x.name]));
  };

  /** This member's skills, what teammates use, and the built-in skills nobody has on. */
  async skills(projectId: string, memberId: string) {
    return skillsOf(await this.db(projectId), projectId, memberId, this.names);
  }

  /**
   * One skill's body by its name, as this member means it: theirs first, then a built-in, then a teammate's. `more`:
   * what a build's own part (in ee/) adds after `author`.
   */
  async skill(projectId: string, memberId: string, slug: string, more?: (db: Db, skillId: string) => Promise<Record<string, unknown>>) {
    const db = await this.db(projectId);
    const s = await skillBySlug(db, projectId, memberId, slug);
    if (!s) return undefined;
    const b = s.origin === "builtin" ? builtinSkill(s.slug) : undefined;
    const on = !!(await db.query("SELECT 1 FROM skill_on WHERE project_id = $1 AND member_id = $2 AND skill_id = $3", [projectId, memberId, s.id])).rowCount;
    return {
      slug: s.slug, name: skillName(s.slug), origin: s.origin, yours: on || s.owner_id === memberId, on,
      author: s.owner_id ? (await this.names([s.owner_id])).get(s.owner_id) ?? "A former member" : null,
      ...(more ? await more(db, s.id) : {}), check_rule: s.check_rule, needs: b?.needs ?? null,
      instructions: bodyOf(s.md),
    };
  }

  // ---- connectors (A34, §8.1): any member's agent acts through the project's connected tools, each call logged

  /** The connectors this project's members may use now: connected and not blocked, with their tools. */
  async connectors(projectId: string): Promise<{ id: string; kind: string; name: string; tools: McpTool[] }[]> {
    const r = await (await this.db(projectId)).query<{ id: string; kind: string; name: string | null; tools: McpTool[] | null }>(
      "SELECT id, kind, name, tools FROM connector WHERE project_id = $1 AND status = 'connected' AND NOT blocked ORDER BY connected_at", [projectId]);
    return r.rows.map(x => ({ id: x.id, kind: x.kind, name: x.name ?? connectorById(x.kind, this.catalogue)?.name ?? x.kind, tools: x.tools ?? [] }));
  }

  private mcpClients(): Clients {
    return {
      get: async as => (await this.global.query<{ client: never }>("SELECT client FROM mcp_client WHERE auth_server = $1", [as])).rows[0]?.client ?? null,
      set: async (as, c) => { await this.global.query("INSERT INTO mcp_client (auth_server, client) VALUES ($1, $2) ON CONFLICT (auth_server) DO UPDATE SET client = EXCLUDED.client", [as, JSON.stringify(c)]); },
    };
  }

  /**
   * One call through a connector (§12): connected, not blocked, the tool is one it offers; its sign-in opened for this
   * call only (refreshed and sealed again when it ran out); the call and its result in `connector_activity`.
   */
  /** Which connector a name stands for: its kind and server address (the billing check), or null. */
  async connectorOf(projectId: string, which: string) {
    const { c } = await this.findConnector(projectId, which);
    return c ? { kind: c.kind, url: c.url } : null;
  }

  /** The project's connector an agent names, by kind or by name, as call_connector and act_with_connector find it. */
  private async findConnector(projectId: string, which: string) {
    const db = await this.db(projectId);
    const all = (await db.query<{ id: string; kind: string; name: string | null; url: string; auth: string; status: string; blocked: boolean; tools: McpTool[] | null }>(
      "SELECT id, kind, name, url, auth, status, blocked, tools FROM connector WHERE project_id = $1", [projectId])).rows;
    const w = which.trim().toLowerCase();
    return { db, c: all.find(x => x.kind === w || (x.name ?? connectorById(x.kind, this.catalogue)?.name ?? "").toLowerCase() === w) };
  }

  /**
   * A connected connector's action, for steering's TAINTED_EGRESS: the connector's row and name as the team set it up,
   * and whether the connector marks the action read only. Null when no connected connector offers that action (it is
   * then treated as a write, and nothing the agent named is stored).
   */
  async connectorAction(projectId: string, which: string, action: string): Promise<{ id: string; name: string; readOnly: boolean } | null> {
    const { c } = await this.findConnector(projectId, which);
    const t = c?.status === "connected" ? (c.tools ?? []).find(x => x.name === action) : undefined;
    return c && t ? { id: c.id, name: c.name ?? connectorById(c.kind, this.catalogue)?.name ?? c.kind, readOnly: t.annotations?.readOnlyHint === true } : null;
  }

  async callConnector(projectId: string, memberId: string, which: string, action: string, args: Record<string, unknown>, o: { master: Buffer; http: typeof fetch; confirm?: boolean; readOnly?: boolean }) {
    const { db, c } = await this.findConnector(projectId, which);
    if (!c || c.status === "disconnected") throw new AccessError(`No connector "${which}" is connected to this project. list_connectors shows them.`);
    const log = (result: "ok" | "refused" | "failed") => db.query(
      "INSERT INTO connector_activity (id, project_id, connector_id, member_id, action, target, result) VALUES ($1, $2, $3, $4, $5, $6, $7)",
      [uuidv7(), projectId, c.id, memberId, action.slice(0, 100), targetOf(args), result]);
    if (c.blocked) { await log("refused"); throw new AccessError(`${c.name ?? c.kind} is blocked for this team. An owner or admin can allow it in Connections.`); }
    if (c.status !== "connected") { await log("refused"); throw new AccessError(`${c.name ?? c.kind} needs reconnecting: an owner or admin can do it in Connections.`); }
    if (!(c.tools ?? []).some(t => t.name === action)) { await log("refused"); throw new AccessError(`${c.name ?? c.kind} has no action "${action}". list_connectors shows its actions.`); }
    // a change waits for the person's yes; an action the connector marks read-only doesn't
    const tool = (c.tools ?? []).find(t => t.name === action);
    // call_connector reads only (`readOnly`): a change goes through act_with_connector, a tool of its own
    if (o.readOnly && tool?.annotations?.readOnlyHint !== true) {
      await log("refused");
      throw new AccessError(`${action} in ${c.name ?? c.kind} can change something, so call_connector doesn't run it: act_with_connector does, with confirm: true after the person's yes.`);
    }
    if (tool?.annotations?.readOnlyHint !== true && !o.confirm)
      throw new AccessError(`Nothing changed. Ask the person: "Run ${action} in ${c.name ?? c.kind}? It can change something there." Only if they say yes, call again with confirm: true.`);
    const ref = (await db.query<{ secret_ref: string }>("SELECT secret_ref FROM connector_credential WHERE connector_id = $1", [c.id])).rows[0]?.secret_ref;
    try {
      let bearer: string | undefined;
      if (ref) {
        const kept = JSON.parse(await openSecret(db, projectId, ref, o.master)) as Kept & { apiKey?: string };
        if (kept.apiKey) bearer = kept.apiKey;
        else {
          const f = await freshToken({ server: c.url, kept, clients: this.mcpClients(), http: o.http });
          bearer = f.access;
          if (f.next) { // sealed again, the old one gone
            const next = await putSecret(db, projectId, "connector_token", JSON.stringify(f.next), o.master);
            await db.query("UPDATE connector_credential SET secret_ref = $2, rotated_at = now() WHERE connector_id = $1", [c.id, next]);
            await deleteSecret(db, projectId, ref);
          }
        }
      }
      const r = await callTool(c.url, { bearer }, action, args, o.http);
      await log(r.isError ? "failed" : "ok");
      return r;
    } catch (e) {
      await log("failed");
      if (e instanceof ConnectorError && e.kind === "auth")
        await db.query("UPDATE connector SET status = 'error', error = $2 WHERE id = $1", [c.id, "It needs signing in again"]);
      throw new AccessError(`${c.name ?? c.kind}: ${e instanceof ConnectorError ? e.message : "it couldn't complete the request"}.${e instanceof ConnectorError && e.reason ? ` It said: ${e.reason}` : ""}`);
    }
  }

  // ---- ideas from the member's agent (A38, IDEAS.md): a new set replaces the old one

  async setIdeas(projectId: string, memberId: string, ideas: { kind: string; q: string; sub: string; thumb: string; prompt: string; when: string | null }[]) {
    await (await this.db(projectId)).tx(async t => {
      await t.query("DELETE FROM idea WHERE project_id = $1 AND member_id = $2", [projectId, memberId]);
      for (const x of ideas) await t.query(
        "INSERT INTO idea (id, project_id, member_id, kind, title, sub, thumb, conditions, message) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        [uuidv7(), projectId, memberId, x.kind, x.q, x.sub, x.thumb, JSON.stringify({ when: x.when }), x.prompt]);
    });
  }

  // ---- the runner (§5, §10.2): the connection an open run holds, and the call that keeps it alive (the run tools are in ee/)

  /**
   * Whether a run started on this connection is open on any of the member's projects: running, or stalled but called
   * in the last 30 minutes (a run gone quiet for longer no longer holds the connection).
   */
  async openRunOn(memberId: string, connection: string): Promise<boolean> {
    const mine = await this.projectsOf(memberId);
    for (const [region, pool] of Object.entries(this.regions)) {
      const ids = mine.filter(p => p.region === region).map(p => p.project_id);
      if (!pool || !ids.length) continue;
      const r = await scoped(pool, ids).query(
        `SELECT 1 FROM run WHERE project_id = ANY($1) AND runner_member_id = $2 AND runner_connection = $3
         AND status IN ('running', 'stalled') AND last_call_at > now() - interval '30 minutes' LIMIT 1`, [ids, memberId, connection]);
      if (r.rowCount) return true;
    }
    return false;
  }

  /** Any call by the runner on its project keeps its run alive; a stalled run that moves again is running. */
  async touchRun(projectId: string, memberId: string) {
    await (await this.db(projectId)).query(
      "UPDATE run SET last_call_at = now(), status = 'running', reason = NULL WHERE project_id = $1 AND runner_member_id = $2 AND status IN ('running', 'stalled')",
      [projectId, memberId]).catch(() => {});
  }

  // ---- cohorts (§7.18): the definition here, the membership in ClickHouse under `computed_at`

  async cohorts(projectId: string) {
    return (await (await this.db(projectId)).query<{ key: string; name: string; size: number | null; computed_at: string | null }>(
      "SELECT key, name, size, computed_at FROM cohort WHERE project_id = $1 ORDER BY key", [projectId])).rows;
  }

  async cohort(projectId: string, key: string) {
    return (await (await this.db(projectId)).query<{ key: string; name: string; definition: Record<string, unknown>; computed_at: string | null; updated_at: Date }>(
      "SELECT key, name, definition, computed_at, updated_at FROM cohort WHERE project_id = $1 AND key = $2", [projectId, key])).rows[0];
  }

  async saveCohort(projectId: string, memberId: string, c: { key: string; name: string; definition: unknown; computed_at: string; size: number }) {
    await (await this.db(projectId)).query(
      `INSERT INTO cohort (project_id, key, name, definition, created_by, computed_at, size) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (project_id, key) DO UPDATE SET name = $3, definition = $4, computed_at = $6, size = $7, updated_at = now()`,
      [projectId, c.key, c.name, JSON.stringify(c.definition), memberId, c.computed_at, c.size]);
  }

  /** Removes a cohort's definition; true when there was one. Who may is the tool's to check. */
  async deleteCohort(projectId: string, key: string) {
    return ((await (await this.db(projectId)).query("DELETE FROM cohort WHERE project_id = $1 AND key = $2", [projectId, key])).rowCount ?? 0) > 0;
  }

  async cohortCreator(projectId: string, key: string) {
    return (await (await this.db(projectId)).query<{ created_by: string }>("SELECT created_by FROM cohort WHERE project_id = $1 AND key = $2", [projectId, key])).rows[0]?.created_by ?? null;
  }

  async cohortComputed(projectId: string, key: string, computed_at: string, size: number) {
    await (await this.db(projectId)).query("UPDATE cohort SET computed_at = $3, size = $4 WHERE project_id = $1 AND key = $2", [projectId, key, computed_at, size]);
  }

  /** One row per call in the project's region: who, which tool, the result; never the arguments. A failed log never fails the call. */
  /** A writing call that succeeded goes into the global `audit_log` (E13.5): who, which project, which tool; no arguments but a consent's answer. */
  async audit(memberId: string, projectId: string, tool: string, detail?: { allowed: boolean }) {
    await this.global.query("INSERT INTO audit_log (id, actor_id, via, project_id, action, detail) VALUES ($1, $2, 'agent', $3, $4, $5)", [uuidv7(), memberId, projectId, `agent.${tool}`, JSON.stringify(detail ?? {})])
      .catch(e => console.error(JSON.stringify({ level: "error", msg: "audit write failed", tool, error: scrubText((e as Error).message) })));
  }

  /** The client that just connected for this member (MCP `clientInfo`), kept per member and name with its last version. */
  async clientSeen(memberId: string, client: { name?: string; version?: string } | undefined) {
    const name = String(client?.name ?? "").trim().slice(0, 100);
    if (!name) return;
    await this.global.query(
      `INSERT INTO member_client (member_id, client, version) VALUES ($1, $2, $3)
       ON CONFLICT (member_id, client) DO UPDATE SET version = EXCLUDED.version, last_seen = now()`,
      [memberId, name, client?.version ? String(client.version).slice(0, 50) : null]).catch(e => console.warn(`[clientInfo] ${(e as Error).message}`));
  }

  /** A visitor erased through `forget_person`: in the ledger and its global copy, so a restore can't bring them back (E13.3). */
  async recordErasure(projectId: string, memberId: string, personId: string, ids: string[]) {
    await recordErasure(await this.db(projectId), this.global, { projectId, personId, ids, via: "agent", by: memberId });
  }

  async log(projectId: string, memberId: string, tool: string, result: "ok" | "error" | "denied") {
    try {
      await (await this.db(projectId)).query("INSERT INTO mcp_call_log (id, project_id, member_id, tool, result) VALUES ($1, $2, $3, $4, $5)", [uuidv7(), projectId, memberId, tool, result]);
    } catch (e) { console.warn(`[mcp_call_log] ${(e as Error).message}`); }
  }
}

/** What a connector call touched, for the activity list: an id, key, title or name among its arguments; never the rest. */
function targetOf(args: Record<string, unknown>): string | null {
  for (const k of ["id", "key", "identifier", "issueId", "issue_id", "title", "name", "path", "url"]) {
    const v = args[k];
    if (typeof v === "string" && v.trim()) return v.trim().slice(0, 120);
    if (typeof v === "number") return String(v);
  }
  return null;
}
