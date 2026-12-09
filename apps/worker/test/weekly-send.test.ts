/**
 * Who gets the weekly email and when (owner decision 2026-11-30): owners and admins unless they turned it off,
 * members only if they turned it on; Monday from 08:00 in the project's time zone; a project with no visits in either
 * week gets nothing; and a week goes to a member once, however often the worker runs or restarts. The store here is
 * in memory; weekly.int.test.ts runs the same claims against Postgres.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DevMailer, type Mailer } from "@nextanalytica/auth";
import { checkUnsubscribe } from "@nextanalytica/auth/unsubscribe";
import { gatherWeek } from "../src/weekly/facts.ts";
import { sampleAsk } from "../src/weekly/sample.ts";
import { sendWeekly, type WeeklyProject, type WeeklyStore, type Recipient } from "../src/weekly/send.ts";

const KEY = Object.assign(createHash("sha256").update("test").digest(), { keyId: 1, ring: new Map<number, Buffer>() });
const MONDAY = new Date("2026-11-30T07:30:00Z"); // 08:30 in Berlin, 09:30 in Kyiv, 02:30 in New York
const P: WeeklyProject = { id: "0192f1a2-7c3e-7000-8000-00000000a001", label: "northwind.example", domain: "northwind.example", tz: "Europe/Berlin", currency: "EUR" };
const people: Recipient[] = [
  { memberId: "0192f1a2-7c3e-7000-8000-00000000b001", email: "olena@northwind.example", role: "owner", subscribed: null, lang: null },
  { memberId: "0192f1a2-7c3e-7000-8000-00000000b002", email: "admin@northwind.example", role: "admin", subscribed: false, lang: null },
  { memberId: "0192f1a2-7c3e-7000-8000-00000000b003", email: "taras@agency.example", role: "member", subscribed: true, lang: "uk" },
  { memberId: "0192f1a2-7c3e-7000-8000-00000000b004", email: "quiet@agency.example", role: "member", subscribed: null, lang: null },
];

function memoryStore(o: { projects?: WeeklyProject[]; empty?: boolean } = {}) {
  const rows = new Map<string, { sent: boolean }>(); // project:member:week
  let factsAsked = 0;
  const store: WeeklyStore = {
    projects: async () => o.projects ?? [P],
    recipients: async () => people,
    claimed: async (p, week) => new Set([...rows.keys()].filter(k => k.startsWith(`${p}:`) && k.endsWith(`:${week}`)).map(k => k.split(":")[1]!)),
    claim: async (p, m, week) => { const k = `${p}:${m}:${week}`; if (rows.has(k)) return false; rows.set(k, { sent: false }); return true; },
    sent: async (p, m, week) => { rows.get(`${p}:${m}:${week}`)!.sent = true; },
    release: async (p, m, week) => { rows.delete(`${p}:${m}:${week}`); },
    facts: async (_p, week) => { factsAsked++; return gatherWeek(o.empty ? async s => ({ ...(await sampleAsk(s)), totals: { visitors: { value: 0, previous: 0 }, visits: { value: 0, previous: 0 } } }) : sampleAsk,
      { week, conversions: [{ key: "purchase", label: "Purchase" }], revenue: true, ads: true, crawlers: true }); },
  };
  return { store, rows, factsAsked: () => factsAsked };
}
const deps = (store: WeeklyStore, mailer: Mailer, now = MONDAY) => ({ store, mailer, appUrl: "https://eu.nextanalytica.app", key: KEY, now, log: () => undefined });

describe("the weekly email's sends", () => {
  it("goes to owners and admins by default and to members who turned it on, each in their language", async () => {
    const { store } = memoryStore(), mailer = new DevMailer(true);
    expect(await sendWeekly(deps(store, mailer))).toEqual({ projects: 1, emails: 2, empty: 0, failed: 0 });
    expect(mailer.sent.map(m => m.to)).toEqual(["olena@northwind.example", "taras@agency.example"]);
    const [olena, taras] = mailer.sent;
    expect(olena!.subject).toBe("northwind.example: your week, Nov 23–29");
    expect(taras!.subject).toBe("northwind.example: ваш тиждень, 23–29 листопада");
    expect(olena!.html).toContain("<!doctype html>");
    // a one-click unsubscribe link of her own, in the text and the headers
    const url = new URL(/^<(.+)>$/.exec(olena!.headers!["List-Unsubscribe"]!)![1]!);
    expect(url.pathname).toBe(`/api/projects/${P.id}/weekly-email/unsubscribe`);
    expect(url.searchParams.get("m")).toBe(people[0]!.memberId);
    expect(checkUnsubscribe(KEY, P.id, people[0]!.memberId, url.searchParams.get("t")!)).toBe(true);
    expect(olena!.headers!["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(olena!.text).toContain(url.href);
  });

  it("sends a week once: a second run, or a restarted worker, sends nothing and asks no numbers", async () => {
    const m = memoryStore(), first = new DevMailer(true), again = new DevMailer(true);
    await sendWeekly(deps(m.store, first));
    expect(m.factsAsked()).toBe(1);
    expect(await sendWeekly(deps(m.store, again, new Date("2026-11-30T15:00:00Z")))).toEqual({ projects: 0, emails: 0, empty: 0, failed: 0 });
    expect(again.sent).toEqual([]);
    expect(m.factsAsked()).toBe(1);
  });

  it("a worker that stopped between the claim and the send doesn't send that week again", async () => {
    const m = memoryStore();
    await m.store.claim(P.id, people[0]!.memberId, "2026-11-23"); // claimed, never marked sent: the worker died mid-send
    const mailer = new DevMailer(true);
    await sendWeekly(deps(m.store, mailer));
    expect(mailer.sent.map(x => x.to)).toEqual(["taras@agency.example"]);
  });

  it("a send that fails gives its claim back, so the next run tries again", async () => {
    const m = memoryStore();
    const failing: Mailer = { send: async to => { if (to === "taras@agency.example") throw new Error("mail provider answered 502"); } };
    expect(await sendWeekly(deps(m.store, failing))).toMatchObject({ emails: 1, failed: 1 });
    expect([...m.rows.entries()]).toEqual([[`${P.id}:${people[0]!.memberId}:2026-11-23`, { sent: true }]]);
    const mailer = new DevMailer(true);
    expect(await sendWeekly(deps(m.store, mailer))).toMatchObject({ emails: 1, failed: 0 });
    expect(mailer.sent.map(x => x.to)).toEqual(["taras@agency.example"]);
  });

  it("waits for Monday 08:00 in each project's own time zone", async () => {
    const ny = { ...P, id: "0192f1a2-7c3e-7000-8000-00000000a002", tz: "America/New_York" };
    const m = memoryStore({ projects: [P, ny] }), mailer = new DevMailer(true);
    expect((await sendWeekly(deps(m.store, mailer))).projects).toBe(1); // New York is at 02:30
    expect(await sendWeekly(deps(m.store, new DevMailer(true), new Date("2026-11-29T07:30:00Z")))).toMatchObject({ projects: 0 }); // Sunday
  });

  it("skips a project with no visits in either week, and claims nothing for it", async () => {
    const m = memoryStore({ empty: true }), mailer = new DevMailer(true);
    expect(await sendWeekly(deps(m.store, mailer))).toEqual({ projects: 0, emails: 0, empty: 1, failed: 0 });
    expect(mailer.sent).toEqual([]);
    expect(m.rows.size).toBe(0);
  });
});
