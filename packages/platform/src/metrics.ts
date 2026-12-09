/**
 * Metrics (BACKLOG E2.8, E14.1): counters and gauges in memory, read by a scraper in the Prometheus text format from a
 * `/metrics` endpoint that asks for `METRICS_TOKEN`. Labels are small fixed sets (a route group, a status class, a
 * tool, a result), never a project, a person or a path, so nothing personal reaches the metrics system.
 */
type Labels = Record<string, string>;
const key = (l: Labels) => Object.keys(l).sort().map(k => `${k}="${String(l[k]).replace(/["\\\n]/g, "_")}"`).join(",");

export class Metrics {
  private series = new Map<string, { help: string; type: "counter" | "gauge"; values: Map<string, number> }>();

  private get(name: string, help: string, type: "counter" | "gauge") {
    let s = this.series.get(name);
    if (!s) this.series.set(name, s = { help, type, values: new Map() });
    return s;
  }
  inc(name: string, help: string, labels: Labels = {}, by = 1) {
    const s = this.get(name, help, "counter"), k = key(labels);
    s.values.set(k, (s.values.get(k) ?? 0) + by);
  }
  set(name: string, help: string, labels: Labels, value: number) {
    this.get(name, help, "gauge").values.set(key(labels), value);
  }
  /** The Prometheus text format. */
  render(): string {
    const out: string[] = [];
    for (const [name, s] of this.series) {
      out.push(`# HELP ${name} ${s.help}`, `# TYPE ${name} ${s.type}`);
      for (const [k, v] of s.values) out.push(`${name}${k ? `{${k}}` : ""} ${v}`);
    }
    return out.join("\n") + "\n";
  }
}

/** Whether a scrape may read: the bearer token, compared in constant time; no token configured, no scraping. */
export function canScrape(authorization: string | undefined, token: string | undefined): boolean {
  if (!token) return false;
  const got = Buffer.from(authorization ?? ""), want = Buffer.from(`Bearer ${token}`);
  if (got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got[i]! ^ want[i]!;
  return diff === 0;
}
