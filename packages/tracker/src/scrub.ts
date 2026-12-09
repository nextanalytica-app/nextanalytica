/**
 * Personal data and secrets out of every text the tracker sends: the same function in the
 * browser (core.ts, before an event is queued) and at the edge (for older
 * scripts and forged batches), so a reset link's token, an email in a title or a card number on a button never reach
 * a row, an archive, an agent's context or a teammate's screen.
 *
 * Replaced: email addresses (`[email]`); JWTs, UUIDs and runs of 20 or more letters and digits that look random (a
 * digit in them, or capitals after the first letter) (`[token]`); card-like runs of 13 to 19 digits, spaces or dashes
 * between (`[number]`). Words, slugs (`how-to-grow-2025`) and short ids stay, so paths still group into pages. A
 * site's own phone number on a button stays too; phone numbers in addresses come out in `scrubUrl`.
 */
export const scrub = (s: string): string => s
  .replace(/[\w.%+-]+(?:@|%40)[\w-]+\.[\w.-]+/gi, "[email]")
  .replace(/eyJ[\w-]*\.[\w-]*\.[\w-]*|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|[a-z\d]{20,}/gi, (m) => (/[.-]/.test(m) || /\d/.test(m) || (/[A-Z]/.test(m.slice(1)) && /[a-z]/.test(m)) ? "[token]" : m))
  .replace(/\b(?:\d[ -]?){12,18}\d\b/g, "[number]");

/**
 * A page's address, on top of `scrub`: phone numbers a visitor typed into a form that sends by GET, or that a link
 * carries (`?phone=+380671234567`, `/call/%2B44%2020…`), with their country code or as `(555) 123-4567` (`[phone]`).
 * Dates, years, prices and short numbers stay.
 */
export const scrubUrl = (s: string): string => scrub(s)
  .replace(/(?:\+|%2B)\(?\d{1,3}\)?(?:[ .\-]|%20)?(?:\(?\d{1,4}\)?(?:[ .\-]|%20)?){2,5}\d{1,4}\b|\(\d{3}\)(?: |%20)?\d{3}[-.]\d{4}\b/gi, (m) => ((m.match(/\d/g)?.length ?? 0) >= 7 ? "[phone]" : m));
