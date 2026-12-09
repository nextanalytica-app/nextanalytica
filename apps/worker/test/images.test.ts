/** The Node images (infra/docker): the install reused by a code-only commit, and only what an image reads sent to the build. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
const ignored = read(".dockerignore").split("\n").map(l => l.trim()).filter(l => l && !l.startsWith("#"));

describe("the Node images' builds", () => {
  for (const file of ["infra/docker/node.Dockerfile", "infra/docker/caddy.Dockerfile"]) {
    it(`${file} installs from the manifests alone, before the code is copied`, () => {
      const lines = read(file).split("\n");
      const install = lines.findIndex(l => /^RUN pnpm install --frozen-lockfile/.test(l));
      expect(install).toBeGreaterThan(0);
      // the install's stage starts from the manifests stage's output and copies the whole tree only after the install
      const stage = lines.slice(0, install).findLastIndex(l => l.startsWith("FROM "));
      expect(lines.slice(stage, install)).toContain("COPY --from=manifests /out ./");
      expect(lines.slice(stage, install).some(l => /^COPY (--\S+ )*(\.|\/src) /.test(l))).toBe(false);
    });

    it(`${file} strips the tree for the open build before anything installs, and copies the context once`, () => {
      const lines = read(file).split("\n");
      const at = (l: string) => lines.indexOf(l);
      const copy = at("COPY . ."), arg = at('ARG WITHOUT_EE=""'), strip = at('RUN if [ -n "$WITHOUT_EE" ]; then bash scripts/strip-ee.sh .; fi');
      const out = lines.findIndex(l => l.startsWith("RUN mkdir -p /out")), install = lines.findIndex(l => /^RUN pnpm install --frozen-lockfile/.test(l));
      expect(copy).toBeGreaterThan(0);
      expect(copy < arg && arg < strip && strip < out && out < install).toBe(true);
      // no later stage copies the context: the only COPY without --from is the first one (and caddy's one Caddyfile)
      const fromContext = lines.filter(l => l.startsWith("COPY ") && !/^COPY (?:\S+ )*--from=/.test(l));
      expect(fromContext).toEqual(file.includes("node") ? ["COPY . ."] : ["COPY . .", "COPY ${CADDYFILE} /etc/caddy/Caddyfile"]);
      expect(lines.filter(l => /^COPY --from=manifests (--\S+ )*\/src /.test(l)).length).toBe(file.includes("node") ? 2 : 1);
    });
  }

  it("sends no notes, reports, runbooks or prototypes to a build", () => {
    for (const p of ["reports", "research_notes", "docs", "spikes", "prototype", "plugins", "integrations/wordpress", "/*.md", "infra/prod.env"]) expect(ignored).toContain(p);
  });

  it("keeps what the images read: the docs' pages for the site, the schema for migrate, every package", () => {
    for (const p of ["contents", "services", "packages", "apps", "infra", "integrations", "patches", "scripts", "ee"]) expect(ignored.some(i => i === p || i === `${p}/` || i === `/${p}`)).toBe(false);
  });

  it("every Node image installs and receives ee/", () => {
    for (const p of ["ee", "ee/", "/ee"]) expect(ignored).not.toContain(p);
    expect(read("infra/docker/caddy.Dockerfile").split("\n").some(l => /^RUN pnpm install --frozen-lockfile$/.test(l))).toBe(true);
  });
});
