/**
 * The wizard on fixture apps (BACKLOG E3.4): each framework's usual starter file gets the tag in the right place, an
 * app that already has it is left alone, and a file that doesn't look as expected gets instructions, not a guess.
 */
import { describe, expect, it } from "vitest";
import { diff, framework, installCommand, packageManager, plan, validKey, type App } from "../src/plan.ts";

const KEY = "na_abc123XYZ789";
const fixture = (deps: Record<string, string>, files: Record<string, string>): App => ({
  pkg: { dependencies: deps }, has: p => p in files || Object.keys(files).some(f => f.startsWith(`${p}/`)), read: p => files[p] ?? null,
  list: d => Object.keys(files).filter(f => f.startsWith(`${d}/`) && !f.slice(d.length + 1).includes("/")).map(f => f.slice(d.length + 1)),
});
const after = (app: App) => { const p = plan(app, KEY); if (!p.ok || p.already) throw new Error(JSON.stringify(p)); return p; };

describe("the install wizard", () => {
  it("knows the package manager from the lockfile, and the project token's shape", () => {
    expect(packageManager(fixture({}, { "pnpm-lock.yaml": "" }))).toBe("pnpm");
    expect(packageManager(fixture({}, { "yarn.lock": "" }))).toBe("yarn");
    expect(packageManager(fixture({}, { "bun.lock": "" }))).toBe("bun");
    expect(packageManager(fixture({}, {}))).toBe("npm");
    expect(installCommand("npm")).toEqual(["npm", ["install", "@nextanalytica/tag"]]);
    expect(installCommand("pnpm")).toEqual(["pnpm", ["add", "@nextanalytica/tag"]]);
    expect(validKey(KEY)).toBe(true);
    expect(validKey("sk_live_x")).toBe(false);
  });

  it("Next.js App Router: the component inside <body> of app/layout.tsx", () => {
    const p = after(fixture({ next: "15", react: "19" }, { "app/layout.tsx": `import "./globals.css";\n\nexport default function RootLayout({ children }) {\n  return (\n    <html lang="en">\n      <body>\n        {children}\n      </body>\n    </html>\n  );\n}\n` }));
    expect(p).toMatchObject({ framework: "next-app", file: "app/layout.tsx" });
    expect(p.after).toContain(`import "./globals.css";\nimport { Analytics } from "@nextanalytica/tag/next";`);
    expect(p.after).toContain(`        {children}\n        <Analytics project="${KEY}" />\n      </body>`);
    expect(diff(p.before, p.after)).toMatch(/^\+ import \{ Analytics \}/m);
  });

  it("Next.js Pages Router: next to <Component {...pageProps} />, or a new _app when there is none", () => {
    const p = after(fixture({ next: "14" }, { "pages/_app.tsx": `export default function App({ Component, pageProps }) {\n  return <Component {...pageProps} />;\n}\n` }));
    expect(p.after).toContain(`return <><Component {...pageProps} /><Analytics project="${KEY}" /></>;`);
    const fresh = after(fixture({ next: "14" }, { "pages/index.tsx": "" }));
    expect(fresh).toMatchObject({ file: "pages/_app.tsx", before: null });
    expect(fresh.after).toContain(`<Analytics project="${KEY}" />`);
  });

  it("Remix and React Router, React, Vue", () => {
    expect(after(fixture({ "@remix-run/react": "2" }, { "app/root.tsx": `import { Outlet } from "@remix-run/react";\nexport default function App() {\n  return (<html><body>\n      <Outlet />\n    </body></html>);\n}\n` })).after)
      .toContain(`import { Analytics } from "@nextanalytica/tag/react";`);
    const react = after(fixture({ react: "19", "react-dom": "19" }, { "src/main.tsx": `import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")!).render(<App />);\n` }));
    expect(react.after).toContain(`render(<><App /><Analytics project="${KEY}" /></>)`);
    const vue = after(fixture({ vue: "3" }, { "src/main.ts": `import { createApp } from "vue";\nimport App from "./App.vue";\n\ncreateApp(App).mount("#app");\n` }));
    expect(vue.after).toContain(`createApp(App).use(nextanalytica, { project: "${KEY}" }).mount("#app")`);
    expect(vue.after).toContain(`import App from "./App.vue";\nimport { nextanalytica } from "@nextanalytica/tag/vue";`);
  });

  it("Nuxt, SvelteKit, Astro and Gatsby", () => {
    const nuxt = after(fixture({ nuxt: "3" }, { "nuxt.config.ts": `export default defineNuxtConfig({\n  modules: ["@pinia/nuxt"],\n});\n` }));
    expect(nuxt.after).toContain(`modules: ["@nextanalytica/tag/nuxt", "@pinia/nuxt"]`);
    expect(nuxt.after).toContain(`nextanalytica: { project: "${KEY}" },`);
    const svelte = after(fixture({ "@sveltejs/kit": "2" }, { "src/routes/+page.svelte": "" }));
    expect(svelte).toMatchObject({ file: "src/routes/+layout.svelte", before: null });
    expect(after(fixture({ "@sveltejs/kit": "2" }, { "src/routes/+layout.svelte": `<script lang="ts">\n  let { children } = $props();\n</script>\n\n{@render children()}\n` })).after)
      .toContain(`<script lang="ts">\n  import { inject } from "@nextanalytica/tag/sveltekit";\n  inject({ project: "${KEY}" });`);
    const astro = after(fixture({ astro: "5" }, { "src/layouts/Base.astro": `---\nconst { title } = Astro.props;\n---\n<html>\n  <head>\n    <title>{title}</title>\n  </head>\n</html>\n` }));
    expect(astro.after).toContain(`---\nimport Analytics from "@nextanalytica/tag/astro";\nconst { title }`);
    expect(astro.after).toContain(`<head>\n    <Analytics project="${KEY}" />`);
    expect(after(fixture({ gatsby: "5" }, { "gatsby-config.js": `module.exports = {\n  plugins: [\`gatsby-plugin-image\`],\n};\n` })).after)
      .toContain(`plugins: [\n    { resolve: "@nextanalytica/tag/gatsby", options: { project: "${KEY}" } },`);
  });

  it("puts the import after the last one, side-effect and multi-line imports too, and below \"use client\"", () => {
    const p = after(fixture({ next: "15" }, { "app/layout.tsx": `"use client";\nimport {\n  Inter,\n} from "next/font/google"\nimport './globals.css'\nconst inter = Inter();\nexport default function L({ children }) {\n  return <html><body>\n      {children}\n    </body></html>;\n}\n` }));
    expect(p.after.split("\n").slice(0, 6)).toEqual([`"use client";`, "import {", "  Inter,", `} from "next/font/google"`, "import './globals.css'", `import { Analytics } from "@nextanalytica/tag/next";`]);
    const bare = after(fixture({ next: "15" }, { "app/layout.tsx": `'use client'\nexport default function L({ children }) {\n  return <html><body>\n      {children}\n    </body></html>;\n}\n` }));
    expect(bare.after.split("\n").slice(0, 2)).toEqual(["'use client'", `import { Analytics } from "@nextanalytica/tag/next";`]);
  });

  it("a body on one line, as create-next-app writes it now, gets the tag inside it, before </body>", () => {
    // create-next-app 16: <body className="…">{children}</body> on one line
    const next16 = `export default function RootLayout({ children }: LayoutProps<"/">) {\n  return (\n    <html lang="en">\n      <body className="min-h-full flex flex-col">{children}</body>\n    </html>\n  );\n}\n`;
    const p = after(fixture({ next: "16" }, { "app/layout.tsx": next16 }));
    expect(p.after).toContain(`<body className="min-h-full flex flex-col">{children}<Analytics project="${KEY}" /></body>`);
    // a whole layout on one line: still inside <body>, never above `return`
    const one = `export default function RootLayout({ children }) {\n  return (<html lang="en"><body>{children}</body></html>);\n}\n`;
    const q = after(fixture({ next: "15" }, { "app/layout.tsx": one }));
    expect(q.after).toContain(`<body>{children}<Analytics project="${KEY}" /></body>`);
    expect(q.after).not.toMatch(/<Analytics[^\n]*\n\s*return/);
  });

  it("leaves an app that has the tag alone; says what to do by hand when a file isn't as expected; knows no framework", () => {
    expect(plan(fixture({ vue: "3" }, { "src/main.ts": `import { nextanalytica } from "@nextanalytica/tag/vue";\ncreateApp(App).use(nextanalytica).mount("#app");` }), KEY)).toMatchObject({ ok: true, already: true });
    const odd = plan(fixture({ vue: "3" }, { "src/main.ts": `const app = makeApp();` }), KEY);
    expect(odd).toMatchObject({ ok: false, framework: "vue", byHand: expect.stringContaining(`project: "${KEY}"`) });
    expect(plan(fixture({ express: "5" }, {}), KEY)).toMatchObject({ ok: false, framework: null, byHand: expect.stringContaining("t.js") });
    expect(framework(fixture({ "react-router": "7", "@react-router/dev": "7" }, { "app/root.tsx": "" }))).toBe("remix");
  });
});
