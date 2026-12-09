/**
 * After `vite build`, writes the public site's pages and agent files into `dist` (src/lib/site.ts says what and why).
 * `lib/site.ts` imports TypeScript from the workspace, so it is loaded through Vite itself rather than by Node.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createServer, type Plugin } from "vite";

/** What a self-host serves at every address (Task 8): the shell as built, kept out of search (our hosts answer it too). */
export const appShell = (shell: string) => shell.replace("<head>", '<head>\n<meta name="robots" content="noindex">');

export function sitePages(): Plugin {
  let root = "", outDir = "";
  return {
    name: "nextanalytica:site-pages",
    apply: "build",
    configResolved(c) { root = c.root; outDir = resolve(c.root, c.build.outDir); },
    async closeBundle() {
      const server = await createServer({
        root, configFile: false, logLevel: "error", appType: "custom",
        server: { middlewareMode: true, hmr: false, ws: false },
      });
      try {
        const site = await server.ssrLoadModule("/src/docs/build.ts") as typeof import("./src/docs/build.ts");
        const shell = await readFile(join(outDir, "index.html"), "utf8");
        // the shell as built, before the site pages overwrite index.html
        await writeFile(join(outDir, "app-shell.html"), appShell(shell));
        const files = site.buildFiles(shell);
        for (const f of files) {
          const to = join(outDir, f.path);
          await mkdir(dirname(to), { recursive: true });
          await writeFile(to, f.body);
        }
        this.info?.(`site pages: ${files.length} files`);
      } finally {
        await server.close();
      }
    },
  };
}
