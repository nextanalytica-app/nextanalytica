type Fail = (method: string, path: string, status?: number) => void;

/** A URL's host and path, by pattern: React Native's `URL` can't read either ("not implemented"). */
const parts = (u: string): [string, string] | undefined => {
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?(\[[^\]]*\]|[^:/?#]*)(?::\d*)?([^?#]*)/i.exec(u);
  return m ? [m[1]!.toLowerCase(), m[2] || "/"] : undefined;
};
const hostOf = (h: string) => parts(h.includes("://") ? h : `https://${h}`)?.[0] ?? "";
const under = (h: string, root: string) => h === root || h.endsWith(`.${root}`);

/**
 * Failed requests to the app's own API (`apiHosts` and their subdomains; none by default): 5xx and no answer, never
 * an aborted one, never the SDK's own batches. Method and path only; the tracker core scrubs the path, drops the query
 * and keeps at most 5 a screen, as for a website. React Native's `fetch` runs on its XMLHttpRequest, so watching
 * XMLHttpRequest sees both (and axios) once. The app's request goes on untouched.
 */
export function watchRequests(apiHosts: string[], endpoint: string, fail: Fail): void {
  const hosts = apiHosts.map(hostOf).filter(Boolean), own = hostOf(endpoint);
  const X = (globalThis as { XMLHttpRequest?: typeof XMLHttpRequest }).XMLHttpRequest;
  if (!hosts.length || typeof X?.prototype?.open !== "function") return;
  const check = (m: string, u: string, status?: number) => {
    try {
      const p = parts(u);
      if (p && p[0] !== own && hosts.some((r) => under(p[0], r))) fail(m, p[1], status);
    } catch { /* ours */ }
  };
  const open = X.prototype.open, calls = new WeakMap<XMLHttpRequest, { m: string; u: string; a?: boolean }>();
  X.prototype.open = function (this: XMLHttpRequest, m: string, u: string | URL, ...rest: unknown[]) {
    try {
      if (!calls.has(this)) {
        this.addEventListener("abort", () => { const c = calls.get(this); if (c) c.a = true; });
        this.addEventListener("loadend", () => { const c = calls.get(this); if (c && !c.a && (this.status >= 500 || !this.status)) check(c.m, c.u, this.status || undefined); });
      }
      calls.set(this, { m: String(m), u: String(u) });
    } catch { /* ours: the request goes on */ }
    return (open as (...a: unknown[]) => void).call(this, m, u, ...rest);
  } as typeof open;
}
