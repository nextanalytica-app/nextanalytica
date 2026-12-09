/** Data regions and time zones, as Add a project and Tracking offer them. */
import type { Region } from "./api.ts";

export const REGIONS: Record<Region, { name: string; place: string; flag: string; points: string[] }> = {
  eu: { name: "Europe", place: "Nuremberg, Germany", flag: "🇪🇺", points: ["Faster for you and your visitors in Europe", "Data stays in the EU, which helps with GDPR", "Hosted in Nuremberg, Germany"] },
  us: { name: "United States", place: "Virginia, USA", flag: "🇺🇸", points: ["Faster for you and your visitors in the US", "Hosted in Virginia, USA"] },
};

// the browser's own first, then a short list; the project's days, weekdays and schedules use it (§7.1)
const TZS = ["Europe/London", "Europe/Berlin", "Europe/Paris", "Europe/Warsaw", "Europe/Kyiv", "Europe/Istanbul", "America/New_York", "America/Chicago",
  "America/Denver", "America/Los_Angeles", "America/Sao_Paulo", "Asia/Dubai", "Asia/Kolkata", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney", "UTC"];
// some browsers still answer with old names (Europe/Kiev); we show the current one
const RENAMED: Record<string, string> = { "Europe/Kiev": "Europe/Kyiv", "Asia/Calcutta": "Asia/Kolkata", "Asia/Saigon": "Asia/Ho_Chi_Minh", "Asia/Katmandu": "Asia/Kathmandu" };
export const guessTz = () => { const z = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; return RENAMED[z] ?? z; };
export const guessRegion = (): Region => (/^(Europe|Africa)\//.test(guessTz()) ? "eu" : "us");
export const tzOffset = (tz: string) => {
  try { return new Intl.DateTimeFormat("en", { timeZone: tz, timeZoneName: "shortOffset" }).formatToParts(new Date()).find(p => p.type === "timeZoneName")!.value.replace("GMT", "UTC"); }
  catch { return ""; }
};
export const tzName = (tz: string) => tz.replace(/_/g, " ").replace(/^.*\//, "");
export const tzList = (cur: string) => [...new Set([cur, guessTz(), ...TZS])];

/** "14 Nov", or "14 Nov 2025" when it isn't this year. */
export const day = (iso: string) => {
  const d = new Date(iso), thisYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(thisYear ? {} : { year: "numeric" }) });
};
