/**
 * Builds the chart view (spec 2026-11-20 charts) into one HTML file the server reads: `src/ui/page.html` with the
 * bundle of `src/ui/main.ts` inlined in its one `<script>`. The file is committed (the server runs from source with no
 * build step); `test/ui-bundle.test.ts` fails when it is out of date. Run: `pnpm --filter @nextanalytica/mcp ui:build`.
 */
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const ui = (f: string) => fileURLToPath(new URL(`../src/ui/${f}`, import.meta.url));
export const CHART_HTML = ui("chart.html");

export async function buildHtml(): Promise<string> {
  const out = await build({
    entryPoints: [ui("main.ts")], bundle: true, format: "iife", minify: true, target: "es2020",
    write: false, legalComments: "none", charset: "utf8", logLevel: "silent",
  });
  // nothing in the script may close the script element early
  const js = out.outputFiles[0]!.text.trim().replace(/<\/(script)/gi, "<\\/$1");
  const page = await readFile(ui("page.html"), "utf8");
  if (!page.includes("<!--script-->")) throw new Error("page.html has no <!--script--> marker.");
  return page.replace("<!--script-->", () => `<script>${js}</script>`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const html = await buildHtml();
  await writeFile(CHART_HTML, html);
  console.log(`${CHART_HTML}: ${Buffer.byteLength(html)} bytes`);
}
