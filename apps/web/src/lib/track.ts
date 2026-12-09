/**
 * Our own tag's custom events (index.html loads it on nextanalytica.app and dash.nextanalytica.app only). Until the
 * tag has loaded, events wait in the queue it reads on start; where it never loads (localhost), nothing is sent.
 * The conversions on the nextanalytica.app project count these names: keep them in step.
 */
type Na = { track?: (name: string) => void; __q?: [string, unknown[]][] };

export function track(name: "signup" | "project_added") {
  const w = window as unknown as { nextanalytica?: Na };
  const na = (w.nextanalytica ??= { __q: [] });
  if (na.track) na.track(name);
  else (na.__q ??= []).push(["track", [name]]);
}

/** A new account's first sign-in lands marked `welcome=1` (@nextanalytica/auth `welcome`): count it once, drop the mark. */
export function countSignup(loc: Pick<Location, "href"> = location, h: Pick<History, "replaceState" | "state"> = history) {
  const u = new URL(loc.href);
  if (!u.searchParams.has("welcome")) return false;
  track("signup");
  u.searchParams.delete("welcome");
  h.replaceState(h.state, "", u.pathname + u.search + u.hash);
  return true;
}
