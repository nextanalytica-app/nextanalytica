/**
 * The weekly email (owner decision 2026-11-30): for owners, admins and agency clients without an agent, last week's
 * numbers each Monday from 08:00 in the project's time zone. Private: it goes only to the project's own members, to
 * owners and admins unless they turned it off and to members who turned it on (weekly_email_choice), and its links
 * open the project in the web app, never a public page.
 *
 * The region's leader queues `weekly_email` every 15 minutes (schedule.ts); a project whose Monday 08:00 has come gets
 * its week sent. Each member's week is claimed (weekly_email_sent) before it is sent, so a second run or a restarted
 * worker never sends it twice; a send that fails gives the claim back and the next run tries again; a worker that dies
 * between the claim and the send leaves that member without the week rather than risk sending it twice.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import type pg from "pg";
import type { Mailer } from "@nextanalytica/auth";
import { unsubscribeToken, type SigningKey } from "@nextanalytica/auth/unsubscribe";
import { sourceByKind } from "@nextanalytica/core/sources";
import { onByDefault, projectLang } from "@nextanalytica/core/weekly-email";
import { crawlSenders, runQuery, scopeClient, sinceOf, surveyAnswers, type ConversionDef } from "@nextanalytica/data";
import { scoped } from "@nextanalytica/db/scope";
import { scrubText } from "@nextanalytica/platform/logger";
import { gatherWeek, weekDue, type WeekFacts } from "./facts.ts";
import { renderWeekly, type Lang } from "./render.ts";

export interface WeeklyProject { id: string; label: string; domain: string | null; tz: string; currency: string }
export interface Recipient { memberId: string; email: string; role: "owner" | "admin" | "member"; subscribed: boolean | null; lang: Lang | null }
/** What sending needs from the databases; `pgWeeklyStore` is the real one. */
export interface WeeklyStore {
  /** Live projects whose tag has been seen. */
  projects(): Promise<WeeklyProject[]>;
  /** Everyone on the project, with their own choice when they made one. */
  recipients(projectId: string): Promise<Recipient[]>;
  /** The members this week was already claimed for. */
  claimed(projectId: string, week: string): Promise<Set<string>>;
  /** Claims a member's week; false when it was claimed already. */
  claim(projectId: string, memberId: string, week: string): Promise<boolean>;
  sent(projectId: string, memberId: string, week: string): Promise<void>;
  /** Gives a claim back after a failed send. */
  release(projectId: string, memberId: string, week: string): Promise<void>;
  facts(project: WeeklyProject, week: { from: string; to: string }): Promise<WeekFacts>;
}
export interface WeeklyDeps { store: WeeklyStore; mailer: Mailer; appUrl: string; key: SigningKey; now: Date; log?: (line: Record<string, unknown>) => void }

/** Whether this member gets it: their own choice, else on for an owner or admin and off for a member. */
export const wants = (r: Recipient) => r.subscribed ?? onByDefault(r.role);
export { projectLang };

export function unsubscribeUrl(appUrl: string, key: SigningKey, projectId: string, memberId: string) {
  const u = new URL(`/api/projects/${projectId}/weekly-email/unsubscribe`, appUrl);
  u.searchParams.set("m", memberId);
  u.searchParams.set("t", unsubscribeToken(key, projectId, memberId));
  return u.href;
}

export async function sendWeekly(d: WeeklyDeps) {
  const log = d.log ?? (l => console.log(JSON.stringify(l)));
  const out = { projects: 0, emails: 0, empty: 0, failed: 0 };
  for (const p of await d.store.projects()) {
    const week = weekDue(p.tz, d.now);
    if (!week) continue;
    // Plan check goes here once billing lands (feat/billing): for now every project gets it.
    try {
      const done = await d.store.claimed(p.id, week.from);
      const todo = (await d.store.recipients(p.id)).filter(r => wants(r) && !done.has(r.memberId));
      if (!todo.length) continue;
      const facts = await d.store.facts(p, week);
      if (facts.empty) { out.empty++; continue; }
      out.projects++;
      for (const r of todo) {
        if (!(await d.store.claim(p.id, r.memberId, week.from))) continue;
        const unsub = unsubscribeUrl(d.appUrl, d.key, p.id, r.memberId);
        const project = new URL(`/projects/${p.id}`, d.appUrl);
        const m = renderWeekly(facts, { lang: r.lang ?? projectLang(p), label: p.label, currency: p.currency, projectUrl: project.href,
          settingsUrl: `${project.href}?w=agent`, unsubscribeUrl: unsub });
        try {
          await d.mailer.send(r.email, m.subject, m.text, { html: m.html, headers: { "List-Unsubscribe": `<${unsub}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } });
          await d.store.sent(p.id, r.memberId, week.from);
          out.emails++;
        } catch (e) {
          out.failed++;
          await d.store.release(p.id, r.memberId, week.from);
          log({ level: "warn", msg: "weekly email not sent", project: p.id, error: scrubText((e as Error).message) });
        }
      }
    } catch (e) { out.failed++; log({ level: "warn", msg: "weekly email failed", project: p.id, error: scrubText((e as Error).message) }); }
  }
  return out;
}

/**
 * The real store: the region's Postgres as `scheduler` (projects, choices, claims, conversions, sources), the global
 * layer for who is on each project (project_role, scoped to that project) and their address, and ClickHouse read
 * through the project's own scope, with the same specs `query` takes.
 */
export function pgWeeklyStore(d: { db: pg.Pool; global: pg.Pool; ch: ClickHouseClient; now: () => Date }): WeeklyStore {
  return {
    projects: async () => (await d.db.query<WeeklyProject>(
      `SELECT id, COALESCE(domain, name) AS label, domain, tz, currency FROM project
       WHERE deleted_at IS NULL AND (verified_at IS NOT NULL OR live_at IS NOT NULL) ORDER BY id`)).rows,
    recipients: async projectId => {
      const roles = (await scoped(d.global, projectId).query<{ member_id: string; role: Recipient["role"] }>("SELECT member_id, role FROM project_role WHERE project_id = $1", [projectId])).rows;
      if (!roles.length) return [];
      const emails = new Map((await d.global.query<{ id: string; email: string }>("SELECT id, email FROM member WHERE id = ANY($1)", [roles.map(r => r.member_id)])).rows.map(r => [r.id, r.email]));
      const choices = new Map((await d.db.query<{ member_id: string; subscribed: boolean; lang: Lang | null }>(
        "SELECT member_id, subscribed, lang FROM weekly_email_choice WHERE project_id = $1", [projectId])).rows.map(r => [r.member_id, r]));
      return roles.filter(r => emails.has(r.member_id)).sort((a, b) => ["owner", "admin", "member"].indexOf(a.role) - ["owner", "admin", "member"].indexOf(b.role))
        .map(r => ({ memberId: r.member_id, email: emails.get(r.member_id)!, role: r.role, subscribed: choices.get(r.member_id)?.subscribed ?? null, lang: choices.get(r.member_id)?.lang ?? null }));
    },
    claimed: async (projectId, week) => new Set((await d.db.query<{ member_id: string }>("SELECT member_id FROM weekly_email_sent WHERE project_id = $1 AND week = $2", [projectId, week])).rows.map(r => r.member_id)),
    claim: async (projectId, memberId, week) => !!(await d.db.query("INSERT INTO weekly_email_sent (project_id, member_id, week) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [projectId, memberId, week])).rowCount,
    sent: async (projectId, memberId, week) => void await d.db.query("UPDATE weekly_email_sent SET sent_at = now() WHERE project_id = $1 AND member_id = $2 AND week = $3", [projectId, memberId, week]),
    release: async (projectId, memberId, week) => void await d.db.query("DELETE FROM weekly_email_sent WHERE project_id = $1 AND member_id = $2 AND week = $3 AND sent_at IS NULL", [projectId, memberId, week]),
    facts: async (p, week) => {
      const row = (await d.db.query<{ retention_days: number; created_at: Date; data_from: string | null }>(
        "SELECT retention_days, created_at, to_char(data_from, 'YYYY-MM-DD') AS data_from FROM project WHERE id = $1", [p.id])).rows[0]!;
      const defs = (await d.db.query<{ key: string; label: string; kind: string; rule: ConversionDef["rule"]; value: ConversionDef["value"] | null; created_at: Date }>(
        "SELECT key, label, kind, rule, value, created_at FROM conversion_def WHERE project_id = $1 ORDER BY key", [p.id])).rows
        .map(({ created_at, value, ...r }) => ({ ...r, value: value ?? undefined, since: created_at.toISOString() }));
      const campaignLinks = (await d.db.query<{ source: string; campaign_id: string; utm_campaign: string }>(
        "SELECT s.kind AS source, l.campaign_id, l.utm_campaign FROM campaign_link l JOIN source s ON s.id = l.source_id WHERE l.project_id = $1", [p.id])).rows;
      const kinds = (await d.db.query<{ kind: string }>("SELECT kind FROM source WHERE project_id = $1 AND status = 'connected'", [p.id])).rows.map(r => sourceByKind(r.kind)?.cat);
      const ch = scopeClient(d.ch, p.id), now = d.now();
      const ctx = { projectId: p.id, campaignLinks, today: new Intl.DateTimeFormat("en-CA", { timeZone: p.tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now),
        keepDays: row.retention_days, conversions: defs.map(x => x.key), conversionDefs: defs, currency: p.currency, since: sinceOf(p.tz, row.created_at, row.data_from) };
      return gatherWeek(s => runQuery(ch, s, ctx), { week, conversions: defs.map(x => ({ key: x.key, label: x.label })),
        revenue: kinds.includes("revenue"), ads: kinds.includes("ads"), crawlers: (await crawlSenders(ch, p.id, now)).length > 0,
        heard: () => surveyAnswers(ch, ctx, week, defs) });
    },
  };
}
