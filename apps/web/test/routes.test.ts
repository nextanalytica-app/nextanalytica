/**
 * The front door in production (infra/docker/Caddyfile.prod) answers an unknown address with a real 404, and serves the
 * app's index.html only on the app's own routes. Every route App.tsx declares (ee/'s own pages too, which it declares
 * from its door) must be one of them, or it is a 404 in production while the dev server (which serves every address)
 * shows it fine.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ee } from "../src/lib/ee.ts";

// production's front door is in the private repository only. The public copy (scripts/publish-public.sh) carries the
// .public-copy marker and skips this; here a missing or empty Caddyfile fails.
const publicCopy = existsSync(new URL("../../../.public-copy", import.meta.url));
const caddy = publicCopy ? "" : readFileSync(new URL("../../../infra/docker/Caddyfile.prod", import.meta.url), "utf8");
if (!publicCopy && !caddy.trim()) throw new Error("infra/docker/Caddyfile.prod is empty");
const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");

describe.skipIf(publicCopy)("the app's routes in production", () => {
  it("every route App.tsx declares is served as the app", () => {
    const appRoutes = new RegExp(/not path_regexp (\^\/\([^\n]+\)\?\$)/.exec(caddy)![1]);
    const declared = [...app.matchAll(/createRoute\(\{[^}]*?path: "([^"]+)"/g)].map(m => m[1].replace(/\$[a-z]+/gi, "x"));
    // the pages ee/ adds (lib/ee.ts) are routes too, declared from the door
    const paths = [...declared, ...(ee.pages ?? []).map(p => p.path)];
    expect(paths).toContain("/connect");
    for (const p of paths) expect(appRoutes.test(p), p).toBe(true);
  });
});
