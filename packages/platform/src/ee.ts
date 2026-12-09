import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ConfigError, eeProblems, type Service } from "./config";

/** ee/'s entry for a service: ee/src/<service>/index.ts at the repository's root. */
export function eeEntry(service: Service, root: URL = new URL("../../../", import.meta.url)): URL {
  return new URL(`ee/src/${service}/index.ts`, root);
}

/**
 * Loads ee/ for a service (billing, and the ad sources where the service has them), or null when this install has none. Only the entry file's absence means "none":
 * an error inside ee/, an entry without a default export or an unreadable file is thrown, so a service never starts
 * open because ee/ is broken. With ee/ absent, a service whose settings need it (EE_REQUIRED, billing's switch; eeProblems) refuses to start.
 * The only dynamic import of a computed path outside ee/ (ee-boundary.test.ts).
 */
export async function loadEe<T>(service: Service, o: { env?: Record<string, string | undefined>; root?: URL } = {}): Promise<T | null> {
  const entry = eeEntry(service, o.root);
  const found = existsSync(fileURLToPath(entry));
  if (!found) {
    const p = eeProblems(service, o.env ?? process.env, false);
    if (p.length) throw new ConfigError(`${service} can't start:\n  ${p.join("\n  ")}`);
  }
  let ee: T | null = null;
  if (found) {
    const d = ((await import(entry.href)) as { default?: unknown }).default;
    // null would read as "no ee/" to a caller's `?? open`: only an object or a function is an entry
    if (d === null || (typeof d !== "object" && typeof d !== "function")) throw new Error(`ee/src/${service}/index.ts has no default export`);
    ee = d as T;
  }
  console.log(JSON.stringify({ level: "info", msg: "ee", service, loaded: found }));
  return ee;
}
