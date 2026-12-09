/**
 * The weekly email for one project, rendered to files to open in a browser. It sends nothing and writes nothing to
 * the databases: it reads the project's week the way the worker does, then writes the HTML and the text.
 *
 *   pnpm --filter @nextanalytica/worker weekly:preview --sample
 *   pnpm --filter @nextanalytica/worker weekly:preview --project <id> [--week 2026-11-23] [--lang uk] [--out ./weekly-preview]
 *
 * --sample needs no database (src/weekly/sample.ts). --project reads the local stack, or the databases PG_EU_URL,
 * PG_GLOBAL_URL and CLICKHOUSE_EU_URL name (REGION=us for the US ones), as the worker's own roles. The week is the
 * Monday it starts on, last week by default.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createClient } from "@clickhouse/client";
import pg from "pg";
import { gatherWeek } from "../src/weekly/facts.ts";
import { renderWeekly, type Lang } from "../src/weekly/render.ts";
import { SAMPLE, sampleAsk, sampleHeard } from "../src/weekly/sample.ts";
import { pgWeeklyStore, projectLang, type WeeklyProject } from "../src/weekly/send.ts";

const { values: a } = parseArgs({ options: { sample: { type: "boolean" }, project: { type: "string" }, week: { type: "string" }, lang: { type: "string" }, out: { type: "string" } } });
if (!a.sample && !a.project) { console.error("Say --sample, or --project <id>."); process.exit(2); }
if (a.lang && a.lang !== "en" && a.lang !== "uk") { console.error("--lang is en or uk."); process.exit(2); }
if (a.week && !/^\d{4}-\d{2}-\d{2}$/.test(a.week)) { console.error("--week is the Monday it starts on, like 2026-11-23."); process.exit(2); }

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** Last week's Monday in the time zone. */
const lastMonday = (tz: string) => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return addDays(today, -(((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7) + 7));
};

let project: WeeklyProject, facts;
if (a.sample) {
  project = { id: SAMPLE.id, label: SAMPLE.label, domain: SAMPLE.label, tz: SAMPLE.tz, currency: SAMPLE.currency };
  const from = a.week ?? "2026-11-23";
  facts = await gatherWeek(sampleAsk, { week: { from, to: addDays(from, 6) }, conversions: SAMPLE.conversions, revenue: true, ads: true, crawlers: true, heard: sampleHeard });
} else {
  const region = process.env.REGION ?? "eu", local = (db: string) => `postgres://scheduler:dev-only@127.0.0.1:15432/${db}`;
  const db = new pg.Pool({ connectionString: process.env[`PG_${region.toUpperCase()}_URL`] ?? local(`na_${region}`), max: 2 });
  const global = new pg.Pool({ connectionString: process.env.PG_GLOBAL_URL ?? local("na_global"), max: 2 });
  const ch = createClient({ url: process.env[`CLICKHOUSE_${region.toUpperCase()}_URL`] ?? `http://na_worker:dev-only@127.0.0.1:18123/${region === "us" ? "nextanalytica_us" : "nextanalytica"}` });
  try {
    const store = pgWeeklyStore({ db, global, ch, now: () => new Date() });
    const found = (await store.projects()).find(p => p.id === a.project);
    if (!found) { console.error("No live project with that id in this region (its tag must have been seen)."); process.exit(1); }
    project = found;
    const from = a.week ?? lastMonday(project.tz);
    facts = await store.facts(project, { from, to: addDays(from, 6) });
  } finally { await db.end(); await global.end(); await ch.close(); }
}

if (facts.empty) console.log("No visits in either week: the worker would skip this project. Rendered anyway.");
const lang = (a.lang as Lang | undefined) ?? projectLang(project);
const app = "https://eu.nextanalytica.app", url = `${app}/projects/${project.id}`;
const m = renderWeekly(facts, { lang, label: project.label, currency: project.currency, projectUrl: url, settingsUrl: `${url}?w=agent`,
  unsubscribeUrl: `${app}/api/projects/${project.id}/weekly-email/unsubscribe?m=preview&t=preview` });
const out = resolve(a.out ?? "weekly-preview");
mkdirSync(out, { recursive: true });
writeFileSync(join(out, `weekly-${lang}.html`), m.html);
writeFileSync(join(out, `weekly-${lang}.txt`), `Subject: ${m.subject}\n\n${m.text}`);
console.log(`${m.subject}\n${join(out, `weekly-${lang}.html`)}\n${join(out, `weekly-${lang}.txt`)}`);
