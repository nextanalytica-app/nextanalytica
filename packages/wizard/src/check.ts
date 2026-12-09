/** `check na_…`: asks the edge whether it knows this tag key. Touches no file and needs no package.json. */
import { validKey } from "./plan.js";

export const DEFAULT_HOST = "https://t.nextanalytica.app";
const KEY_KNOWN = "Key known: nextanalytica knows this key. That is all this checks, not your pages and not an event. Open the site, make a test event, then ask your agent to check it with check_event.";
const NO_REACH = "Couldn't reach nextanalytica.";
const fail = (message: string) => ({ code: 1, message });

export async function check(key: string, o: { fetch?: typeof fetch; host?: string } = {}): Promise<{ code: number; message: string }> {
  if (!validKey(key)) return fail("That doesn't look like a nextanalytica key (na_…).");
  const host = (o.host ?? DEFAULT_HOST).replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(host)) return fail("--api-host must be an http(s) URL.");
  try {
    const r = await (o.fetch ?? fetch)(`${host}/check`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ k: key }), signal: AbortSignal.timeout(10_000),
    });
    if (r.status === 429) return fail("Couldn't check right now: try again in a minute.");
    if (!r.ok) return fail(NO_REACH);
    const known = ((await r.json()) as { known?: unknown } | null)?.known;
    if (known === true) return { code: 0, message: KEY_KNOWN };
    if (known === false) return fail("Unknown key: copy it again from get_tag.");
    return fail(NO_REACH);
  } catch {
    return fail(NO_REACH);
  }
}
