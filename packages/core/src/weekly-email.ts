/**
 * The weekly email's defaults (owner decision 2026-11-30), shared by the worker that sends it and the App API that
 * shows each member's switch: who gets it before they choose, and the language when they haven't picked one.
 */
export type WeeklyLang = "en" | "uk";
export const WEEKLY_LANGS: readonly WeeklyLang[] = ["en", "uk"];

/** Before a member chooses: on for an owner or admin, off for a member (an agency's client turns it on). */
export const onByDefault = (role: string) => role === "owner" || role === "admin";

/** A project's language, as nothing stores one yet: Ukrainian for a Kyiv time zone or a .ua domain, else English. */
export function projectLang(p: { tz: string; domain: string | null }): WeeklyLang {
  return /^Europe\/(Kyiv|Kiev|Uzhgorod|Zaporozhye|Simferopol)$/.test(p.tz) || /\.(ua|укр)$/i.test(p.domain ?? "") ? "uk" : "en";
}
