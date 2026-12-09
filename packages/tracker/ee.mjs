import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * The tracker's door to ee/: the build step ee/ adds (its lazy files and their pins), or null in a build without it.
 * With EE_REQUIRED=on a build without it stops: the cloud's tag is never built without what it loads.
 * Only the entry's absence means "none": an entry without a function as its default export stops the build.
 */
export async function eeBuild({ root = new URL("../../", import.meta.url), env = process.env } = {}) {
  const entry = new URL("ee/src/tracker/index.ts", root);
  if (!existsSync(fileURLToPath(entry))) {
    if (env.EE_REQUIRED === "on") throw new Error("tracker: EE_REQUIRED=on needs ee/, which isn't in this install");
    return null;
  }
  const step = (await import(entry.href)).default;
  if (typeof step !== "function") throw new Error("tracker: ee/'s build step has no default export");
  return step;
}
