/** check_release's numbers from raw `events`, per release label (spec 2026-11-18 §2, §4). Needs the local stack. */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { judgeRelease, pickReleases, releasesSeen, releaseStats, type ReleaseSeen, type ReleaseStats } from "../src/releases.ts";
import type { ProjectContext } from "../src/index.ts";

const run = (process.env.IT_RUN ?? String(Date.now())).replace(/[^a-z0-9_]/gi, "_");
const project = `rel_${run}`, other = `rel_other_${run}`;
const now = Date.now();
const ago = (h: number) => new Date(now - h * 3_600_000);
const ctx: ProjectContext = { projectId: project, today: new Date(now).toISOString().slice(0, 10), keepDays: 30, conversions: ["signup"] };
const marker = ago(2).toISOString();
const markers = [{ at: marker, release: "deploy 2" }];
let ch: ClickHouseClient;
let seen: ReleaseSeen[];
let out: ReleaseStats[];

function ev(projectId: string, at: Date, session: number, release: string, o: Record<string, unknown>) {
  return {
    project_id: projectId, event_id: randomUUID(), ts: at.toISOString().replace("T", " ").replace("Z", ""), day: at.toISOString().slice(0, 10),
    session_id: session, visitor_id: session, consented: 0, hostname: "example.com", channel: "Direct", device: "desktop", country: "US",
    retention_days: 36500, sample_rate: 1, path: "/", route: "/", release, ...o,
  };
}
const pv = (p: string, at: Date, s: number, rl: string, o: Record<string, unknown> = {}) => ev(p, at, s, rl, { type: "pageview", ...o });
const err = (p: string, at: Date, s: number, rl: string, hash: number, message: string, name = "script_error") => ev(p, at, s, rl, { type: "error", name, error_hash: hash, error_message: message });

beforeAll(async () => {
  ch = createClient({ url: STACK.clickhouse });
  for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
    if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await ch.command({ query: st });
  // release a's long tail: 60 error groups, the last 10 seen once
  const tail = Array.from({ length: 60 }, (_, i) => Array.from({ length: i < 50 ? 3 : 1 }, () => err(project, ago(4.9), 1, "a", 1001 + i, `E${i + 1}`))).flat();
  await ch.insert({ table: "events", format: "JSONEachRow", values: [
    // an old label: first seen 20 days ago, one stray page view in the window
    pv(project, ago(20 * 24), 30, "old"), pv(project, ago(0.5), 31, "old"),
    // release a: five visits, a known error, a vital
    pv(project, ago(5), 1, "a"), pv(project, ago(4.9), 1, "a", { path: "/x", route: "/x" }),
    err(project, ago(4.9), 1, "a", 11, "TypeError: old"), ...tail,
    ev(project, ago(4.9), 1, "a", { type: "vital", lcp_ms: 1000, inp_ms: 100 }),
    ...[20, 21, 22].map(s => pv(project, ago(4.5), s, "a")),
    // without a release and before any marker: no label, left out
    pv(project, ago(4), 9, ""),
    // release b: a new error, a new failing request (two messages, one group), a 404 in two visits, a slower vital, a conversion
    pv(project, ago(3), 2, "b"), pv(project, ago(2.95), 2, "b", { path: "/missing", route: "/missing", status: 404 }),
    err(project, ago(2.95), 2, "b", 22, "TypeError: new"), err(project, ago(2.95), 2, "b", 1055, "E55"),
    err(project, ago(2.95), 2, "b", 33, "POST /api/checkout → 500", "request_failed"),
    err(project, ago(2.94), 2, "b", 33, "POST /api/checkout → 502", "request_failed"),
    ev(project, ago(2.95), 2, "b", { type: "vital", lcp_ms: 2000 }),
    ev(project, ago(2.9), 2, "b", { type: "custom", name: "signup" }),
    ...[10, 11, 12].map(s => pv(project, ago(2.9), s, "b")),
    pv(project, ago(2.9), 10, "b", { path: "/missing", route: "/missing", status: 404 }),
    // a tab left on release a after b went out: its visit is a's (its first page view), its second page view is b's
    pv(project, ago(2.8), 6, "a"), pv(project, ago(2.7), 6, "b"),
    // after the marker, events without a release are the marker's
    pv(project, ago(1.5), 4, ""), err(project, ago(1.5), 4, "", 44, "ReferenceError: m"),
    // a third release, its rows interleaved: never counted for a or b
    pv(project, ago(1), 5, "c"), err(project, ago(1), 5, "c", 22, "TypeError: new"), pv(project, ago(1), 5, "c", { path: "/missing", route: "/missing", status: 404 }),
    // a forged label: one event, the newest of all
    pv(project, ago(0.2), 40, "evil"),
    // older than the window
    err(project, ago(19 * 24), 7, "a", 99, "TypeError: ancient"),
    // another project, same labels
    pv(other, ago(3), 3, "b"), err(other, ago(3), 3, "b", 55, "TypeError: theirs"), pv(other, ago(3), 3, "a"),
  ] });
  seen = await releasesSeen(ch, ctx, { markers, days: 14 });
  out = await releaseStats(ch, ctx, { markers, days: 14, conversions: [{ key: "signup", rule: { event: "signup" } }], releases: seen });
});
afterAll(async () => {
  for (const p of [project, other]) await ch.command({ query: "DELETE FROM events WHERE project_id = {p:String}", query_params: { p } });
  await ch.close();
});

describe("releasesSeen", () => {
  it("orders the window's releases by when each was first seen, over the whole history; markers by their time", () => {
    expect(seen.map(x => x.release)).toEqual(["old", "a", "b", `marker:${marker}`, "c", "evil"]);
    expect(seen[0]).toEqual({ release: "old", firstSeen: ago(20 * 24).toISOString(), sessions: 1 });
    expect(seen.find(x => x.release === `marker:${marker}`)!.firstSeen).toBe(marker);
  });
  it("counts each release's visits in the window", () => {
    expect(Object.fromEntries(seen.map(x => [x.release, x.sessions]))).toMatchObject({ a: 5, b: 5, c: 1, evil: 1 });
  });
  it("a stray event of an old label or a forged one-event label is never the default", () => {
    const pick = pickReleases(seen)!;
    expect([pick.cur.release, pick.prev?.release]).toEqual(["b", "a"]);
  });
});

describe("releaseStats", () => {
  const of = (r: string) => out.find(x => x.release === r)!;
  it("gives the releases asked for, in their order, markers labelling events without a release", () => {
    expect(out.map(x => x.release)).toEqual(seen.map(x => x.release));
    expect(of(`marker:${marker}`)).toMatchObject({ pageViews: 1, errors: [{ hash: "44", text: "ReferenceError: m", count: 1, sessions: 1 }] });
  });
  it("counts page views per event and visits by their first page view", () => {
    expect(of("a")).toMatchObject({ pageViews: 6, visits: 5, sessions: 5 });
    expect(of("b")).toMatchObject({ pageViews: 7, visits: 4, sessions: 5 });
  });
  it("splits script errors, failed requests (by group) and 404/5xx paths, only from their own release and window", () => {
    expect(of("a").errors).toHaveLength(61);
    expect(of("a")).toMatchObject({ requests: [], statuses: [] });
    expect(of("b").errors).toEqual([{ hash: "22", text: "TypeError: new", count: 1, sessions: 1 }, { hash: "1055", text: "E55", count: 1, sessions: 1 }]);
    expect(of("b").requests).toEqual([{ hash: "33", text: expect.stringMatching(/^POST \/api\/checkout → 50[02]$/), count: 2, sessions: 1 }]);
    expect(of("b").statuses).toEqual([{ path: "/missing", status: 404, count: 2, sessions: 2 }]);
  });
  it("judges b against every error group of a, not only its 50 most frequent", () => {
    expect(judgeRelease(of("b"), of("a")).new_errors.map(e => e.hash)).toEqual(["22"]);
  });
  it("gives vitals at p75 per route and conversions per visit", () => {
    expect(of("a").vitals).toEqual([{ route: "/", samples: 1, lcp75: 1000, inp75: 100 }]);
    expect(of("b").vitals).toEqual([{ route: "/", samples: 1, lcp75: 2000, inp75: 0 }]);
    expect(of("a").conversions).toEqual([{ name: "signup", visits: 5, converted: 0 }]);
    expect(of("b").conversions).toEqual([{ name: "signup", visits: 4, converted: 1 }]);
  });
  it("never reads another project's events", () => {
    expect(JSON.stringify(out)).not.toContain("theirs");
  });
});
