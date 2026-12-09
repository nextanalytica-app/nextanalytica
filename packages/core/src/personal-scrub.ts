/**
 * Personal data out of what a model reads from a tool: the server's
 * counterpart of the tracker's `scrub` (packages/tracker/src/scrub.ts, which stays in the tracker's own bundle), applied
 * on top of `redact` (keys) to what a connector, an MCP server or the project's analytics hand a model. The website's own public
 * page text is not passed through it: a proposal quotes the page exactly.
 *
 * Replaced: email addresses (`[email]`, as the tracker writes them); phone numbers (`[phone]`), written as phones are:
 * a `+` right before a digit and 8 to 15 digits in all, spaces, dots, dashes or brackets between; or 10 to 15 digits
 * with phone punctuation: an area code in brackets (`(415) 555-0132`), or ten or eleven digits joined by dashes or dots
 * in a phone's own grouping (`PHONE_GROUPS`: `415-555-0132`, `050.123.45.67`). A run of numbers with only spaces between
 * is never a phone, nor is one unbroken run without a `+`, nor (without a `+` or brackets) a decimal followed by a space
 * and another number; a phone followed by a separate decimal loses the phone and keeps the decimal. Left as
 * they are: dates, times, decimals and lists of them (`50.4501 30.5234`), percentages, prices, counts, years and ranges
 * (`2024-2025-2026`), versions, dotted addresses, ISBNs and SKUs, timestamps and ids (`sr_1730000000000`,
 * `0123456789`), a `+` that is an operator (`x + 1013904223`). When in doubt the text stays: a phone that slips through
 * costs less than a metric read as `[phone]`.
 *
 * JSON in, JSON out: a match never spans a quote, a comma or a colon; it may start right after an escape (`\n`, `\t`,
 * `\r`, `\b`, `\f`, or a whole `\uXXXX`), never inside one, so ASCII-escaped text stays valid JSON with its numbers.
 */
export function personalScrub(text: string): string {
  return phoneScrub(text.replace(EMAIL, "[email]"));
}

/**
 * The phone part of `personalScrub` alone, by the same rule and with the same limits (an unbroken or space-separated run
 * without a `+` is not taken). The edge applies it to the free text of what a tracker sends; the
 * tracker's own scrub has already taken emails there.
 */
export function phoneScrub(text: string): string {
  return text.replace(CANDIDATE, (m: string, at: number, all: string) => {
    const before = all.slice(Math.max(0, at - 2), at), after = all.slice(at + m.length, at + m.length + 5);
    if (isPhone(m, before, after)) return "[phone]";
    // A phone and a separate decimal after it (`415-555-0132 12.5`) read as one run: the phone goes, the decimal stays.
    if (!/^[+(]/.test(m) && m.includes(" ")) {
      // Cut only where a decimal starts after a space; the longest phone before it wins.
      // A phone is at most 15 digits with their separators, so only the first 40 characters are tried (one pass on a long run).
      const cut = [...m.slice(0, 41).matchAll(/ (?=\d+\.\d)/g)].map((x) => x.index!).reverse().find((i) => isPhone(m.slice(0, i), before, m.slice(i, i + 5)));
      if (cut !== undefined) return `[phone]${m.slice(cut)}`;
    }
    return m;
  });
}

/** A decimal followed by a space and another number (`50.4501 30.5234`, `12.50 13.75`): a list of values, never a phone. */
const DECIMAL_LIST = /\.\d+ \d/;

/** The placeholders `personalScrub` writes: text holding one was built from what a model was shown, not from the site. */
export const SCRUB_PLACEHOLDERS = ["[email]", "[phone]"] as const;

/** The first placeholder in a value (any string at any depth of an object or a list), or undefined. */
export function placeholderIn(v: unknown, depth = 0): string | undefined {
  if (typeof v === "string") return SCRUB_PLACEHOLDERS.find((p) => v.includes(p));
  if (depth > 64 || !v || typeof v !== "object") return undefined;
  for (const x of Array.isArray(v) ? v : Object.values(v)) {
    const p = placeholderIn(x, depth + 1);
    if (p) return p;
  }
  return undefined;
}

/** Why a change holding a placeholder is refused, in words both the person and the model read. */
export const placeholderRefusal = (p: string) => `This text holds a placeholder for hidden personal data (${p}); it can't be written to the site.`;

/**
 * Where a match may start besides after a non-word character: right after a whole escape (`\n` and its kind, or a
 * complete `\uXXXX`); and never at an escape's own letter or inside its hex digits.
 */
const ESCAPED = String.raw`(?<=\\[ntrbf])|(?<=\\u[0-9A-Fa-f]{4})`;
const NOT_IN_ESCAPE = String.raw`(?<!\\)(?<!\\u[0-9A-Fa-f]{0,3})`;

/** The tracker's email pattern, tried only where a run of its characters starts (so a long text costs one pass, not one per character). */
const EMAIL = new RegExp(String.raw`(?:(?<![\w.%+-])|${ESCAPED})${NOT_IN_ESCAPE}[\w.%+-]+(?:@|%40)[\w-]+\.[\w.-]+`, "gi");

/**
 * A run of digits that could be a phone: a `+` right before a digit, or a `(`, may start it; between digits one
 * separator (space, dot, dash) or a bracket. It never starts inside a word, a number, a path or a decimal.
 */
const CANDIDATE = new RegExp(String.raw`(?:(?<![\w.,/+\-(])|${ESCAPED})${NOT_IN_ESCAPE}(?:\+(?=\d)|\()?\d(?:\d|(?:\)[ .-]?|[ .-]?\(|[ .-])(?=\d))*`, "g");

const CURRENCY_BEFORE = /[$€£¥₴₽]\s?$/;
/** What follows a number that makes it a measure: a word or unit, a percentage, a time, a decimal or more thousands, a currency. */
const MEASURE_AFTER = /^(?:[\w%@/:]|[.,]\d|\s?%|\s?(?:€|\$|£|₴|USD|EUR|GBP|UAH))/;
/** 1 234 567 890, 1.234.567.890, +12 345 678: a count. */
const THOUSANDS = /^\+?\d{1,3}([ .])\d{3}(?:\1\d{3})*$/;

const year = (y: string) => /^(?:19|20)\d\d$/.test(y);
const dm = (a: string, b: string) => { const x = Number(a), y = Number(b); return x >= 1 && y >= 1 && ((x <= 31 && y <= 12) || (x <= 12 && y <= 31)); };
/** Whether a run holds a date (2026-11-08, 08.11.2026). */
function hasDate(m: string): boolean {
  for (const d of m.matchAll(/(?<!\d)(\d{1,4})[-./](\d{1,2})[-./](\d{1,4})(?!\d)/g)) {
    const [, a, b, c] = d as unknown as [string, string, string, string];
    if ((year(a) && dm(c, b)) || (year(c) && dm(a, b))) return true;
  }
  return false;
}

/** A dotted address: four parts of 1 to 3 digits, none above 255 and none with a leading zero. */
const isAddress = (parts: string[]) => parts.length === 4 && parts.every((p) => p.length <= 3 && Number(p) <= 255 && (p === "0" || !p.startsWith("0")));

/**
 * The groupings a phone written without `+` or brackets takes (`415-555-0132`, `1-800-555-0132`, `050-123-45-67`,
 * `050.12.34.567`, `01.23.45.67.89`, five pairs only with a trunk 0 first): ten or eleven digits in all. Years, ranges and versions (`2024-2025-2026`,
 * `130.10.2849.68`) have other groupings, so they stay.
 */
const PHONE_GROUPS = new Set(["3-3-4", "1-3-3-4", "3-3-2-2", "3-2-2-3", "2-2-2-2-2"]);

function isPhone(m: string, before: string, after: string): boolean {
  if (MEASURE_AFTER.test(after) || CURRENCY_BEFORE.test(before)) return false;
  const digits = m.replace(/\D/g, "").length;
  // A `+` right before a digit is judged by its own rule first, dots among its separators included (`+33 1.23 45 67 89`).
  if (m.startsWith("+")) return digits >= 8 && digits <= 15 && m.replace(/[\d+]/g, "") !== "." && !THOUSANDS.test(m);
  if (digits < 10 || digits > 15 || hasDate(m) || THOUSANDS.test(m)) return false;
  // An area code in brackets.
  if (/^\(\d{2,5}\)/.test(m)) return true;
  // Without a `+` or brackets, a list of decimals is never a phone.
  if (DECIMAL_LIST.test(m)) return false;
  // Otherwise groups joined by dashes or dots (spaces may sit beside them), in a phone's own grouping only.
  if (!/[-.]/.test(m) || /[()]/.test(m)) return false;
  const groups = m.split(/[ .-]/);
  if (/^[\d.]+$/.test(m) && isAddress(groups)) return false;
  if (groups.some((g) => !/^\d{1,4}$/.test(g)) || groups.every((g) => g.length === 4)) return false;
  const shape = groups.map((g) => g.length).join("-");
  // Five pairs is a phone only with its trunk 0 first (`01.23.45.67.89`); `10.20.30.40.50` is a version.
  return (digits === 10 || digits === 11) && PHONE_GROUPS.has(shape) && (shape !== "2-2-2-2-2" || groups[0]!.startsWith("0"));
}
