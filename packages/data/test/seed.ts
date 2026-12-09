/**
 * A deterministic set of visits for tests: every visit is generated from a seed, written as raw events, and also
 * counted here in plain TypeScript, so a test can compare what the rollups and `query` say with the truth.
 */
import { randomUUID } from "node:crypto";

export interface SeedVisit {
  day: string; session: number; channel: string; device: string; country: string; campaign: string;
  pages: string[]; demo: boolean; order: number; formStarted: boolean; abandonedAt?: string; scroll: number;
}

const CHANNELS = ["Organic search", "Paid search", "Direct", "AI assistants", "Referral"];
const DEVICES = ["desktop", "mobile", "tablet"];
const PAGES = ["/", "/pricing", "/blog/a", "/blog/b", "/demo"];

export function makeVisits(days: string[], perDay: number, seed = 7): SeedVisit[] {
  let s = seed;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)];
  const out: SeedVisit[] = [];
  let session = 1;
  for (const day of days) for (let i = 0; i < perDay; i++) {
    const n = 1 + Math.floor(rnd() * 4);
    const pages = Array.from({ length: n }, (_, k) => (k === 0 ? pick(PAGES) : pick(PAGES)));
    const channel = pick(CHANNELS);
    const formStarted = pages.includes("/demo") && rnd() < 0.8;
    const demo = formStarted && rnd() < 0.5;
    out.push({
      day, session: session++, channel, device: pick(DEVICES), country: pick(["DE", "UA", "US", "PL"]),
      campaign: channel === "Paid search" ? pick(["brand", "generic"]) : "",
      pages, demo, order: rnd() < 0.1 ? 49_000_000 : 0, formStarted,
      abandonedAt: formStarted && !demo ? pick(["email", "company", "phone"]) : undefined,
      scroll: Math.floor(rnd() * 100),
    });
  }
  return out;
}

const route = (p: string) => (p.startsWith("/blog/") ? "/blog/:slug" : p);

/** The raw events of the visits, as JSONEachRow rows for `events`. */
export function toEvents(projectId: string, visits: SeedVisit[]) {
  const rows: Record<string, unknown>[] = [];
  for (const v of visits) {
    let t = Date.parse(v.day + "T10:00:00Z") + v.session * 1000;
    const common = {
      project_id: projectId, day: v.day, session_id: v.session, visitor_id: 1_000_000 + v.session, consented: 0,
      hostname: "example.com", channel: v.channel, device: v.device, country: v.country, utm_campaign: v.campaign,
      utm_source: v.campaign ? "google" : "", utm_medium: v.campaign ? "cpc" : "", retention_days: 36500, sample_rate: 1,
    };
    const at = () => new Date((t += 5000)).toISOString().replace("T", " ").replace("Z", "");
    v.pages.forEach((p, k) => {
      rows.push({ ...common, event_id: randomUUID(), ts: at(), type: "pageview", path: p, route: route(p), seq: k });
      if (k === v.pages.length - 1) rows.push({ ...common, event_id: randomUUID(), ts: at(), type: "leave", path: p, route: route(p), scroll_pct: v.scroll, engaged_ms: 3000 });
    });
    if (v.formStarted) {
      rows.push({ ...common, event_id: randomUUID(), ts: at(), type: "form", name: "start", form_id: "demo", path: "/demo", route: "/demo" });
      const fields = ["email", "company", "phone"];
      const stop = v.abandonedAt ? fields.indexOf(v.abandonedAt) : fields.length - 1;
      for (let f = 0; f <= stop; f++) rows.push({ ...common, event_id: randomUUID(), ts: at(), type: "form", name: "field", field: fields[f], form_id: "demo", path: "/demo", route: "/demo" });
      if (v.demo) rows.push({ ...common, event_id: randomUUID(), ts: at(), type: "form", name: "submit", form_id: "demo", path: "/demo", route: "/demo" });
    }
    if (v.order) rows.push({ ...common, event_id: randomUUID(), ts: at(), type: "order", value_micros: v.order, currency: "EUR", order_ref: `o${v.session}`, path: "/", route: "/" });
    rows.push({ ...common, event_id: randomUUID(), ts: at(), type: "vital", path: v.pages[0], route: route(v.pages[0]), lcp_ms: 1000 + v.session % 2000, inp_ms: 100, fcp_ms: 500, ttfb_ms: 200, cls: 0.05 });
  }
  return rows;
}
