/**
 * The Site window's words and rights (screens/windows/Site.tsx), kept pure so they are tested without a page:
 * the state line, the Google Analytics and pixels row, the Keys row, who may change what, and reading what is typed.
 */
import type { Project, Role, VendorTags } from "./api.ts";

/** "Nov 17" in the project's own time zone, with the year when it isn't this one there. */
function onDay(iso: string, tz: string, now: Date) {
  const fmt = (zone: string) => {
    const year = (d: Date) => new Intl.DateTimeFormat("en-US", { year: "numeric", timeZone: zone }).format(d);
    const d = new Date(iso);
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: zone, ...(year(d) === year(now) ? {} : { year: "numeric" }) });
  };
  try { return fmt(tz); } catch { return fmt("UTC"); } // a zone this browser doesn't know
}

/** The bar at the top: live since the day the tag was found, or what to do before that. */
export function siteState(p: Pick<Project, "live" | "verifiedAt" | "tz">, now = new Date()): { live: boolean; title: string; sub?: string } {
  if (p.live) return { live: true, title: p.verifiedAt ? `Live since ${onDay(p.verifiedAt, p.tz, now)}` : "Live" };
  return { live: false, title: "Not on your site yet", sub: "Your agent can put it on for you: copy a message, paste it into Claude and it checks that visits count." };
}

/** "A, B and C": no Oxford comma. */
const and = (l: string[]) => l.length < 2 ? l.join("") : `${l.slice(0, -1).join(", ")} and ${l[l.length - 1]}`;

/** The Google Analytics and pixels row: the vendors on, or None (also for an API from before vendor tags). */
export function tagsValue(t: VendorTags | undefined): string {
  const on = t ? [t.ga && "Google Analytics 4", t.aw && "Google Ads", t.fb && "Meta Pixel"].filter((x): x is string => !!x) : [];
  return on.length ? and(on) : "None";
}

/**
 * What each role may change here (the server checks again): the owner deletes; owner and admin change the tags,
 * the domains, the time zone, the project's keys (token, server events key) and connect tools. A member reads.
 * Everyone makes their own agent keys.
 */
export function siteCanEdit(role: Role): { tags: boolean; delete: boolean; domains: boolean; timeZone: boolean; keys: boolean; tools: boolean } {
  const admin = role !== "member";
  return { tags: admin, delete: role === "owner", domains: admin, timeZone: admin, keys: admin, tools: admin };
}

/**
 * The Keys row in For developers: the project's own keys, the token and the server events key. The person's agent
 * keys are listed on the page too, but they work on all their projects, so they aren't counted here.
 */
export const keysValue = (p: Pick<Project, "serverKeyAt">) => p.serverKeyAt ? "2 keys" : "1 key";

/** A domain's or an app's value: a verified main domain is Main; anything not verified yet is orange, it needs you. */
export const domainValue = (verified: boolean, main: boolean): { value: string; tone?: "stop" } =>
  !verified ? { value: "Not verified", tone: "stop" } : { value: main ? "Main" : "Verified" };

/** A subdomain as typed (`shop`, `shop.example.com`, a pasted address) as the full address, or null if it isn't one. */
export function subdomain(typed: string, domain: string): string | null {
  let s = typed.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (s.endsWith("." + domain)) s = s.slice(0, -(domain.length + 1));
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(s) ? `${s}.${domain}` : null;
}

/** A tool connected by its address alone is named after its host. */
export function toolName(url: string): string {
  try { return new URL(url.trim()).hostname; } catch { return ""; }
}
