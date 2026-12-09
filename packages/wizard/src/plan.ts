/**
 * The install wizard's plan (BACKLOG E3.4, §7.10): from an app's files, which framework it is, which package manager
 * it uses, and the one file to change, with its new text. Pure: it reads what it's given and writes nothing, so the
 * change is shown first and applied only on a yes. When a file doesn't look as expected, it says what to add by hand
 * instead of guessing.
 */
export type Framework = "next-app" | "next-pages" | "remix" | "react" | "vue" | "nuxt" | "sveltekit" | "astro" | "gatsby";
export type PackageManager = "pnpm" | "yarn" | "bun" | "npm";
export const PACKAGE = "@nextanalytica/tag";

/** The app as the wizard sees it: package.json, which files exist, and a file's text. */
export interface App { pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }; has: (path: string) => boolean; read: (path: string) => string | null; list: (dir: string) => string[] }

export type Plan =
  | { ok: true; framework: Framework; file: string; before: string | null; after: string; already: false }
  | { ok: true; framework: Framework; file: string; already: true }
  | { ok: false; framework: Framework | null; why: string; byHand?: string };

export const validKey = (k: string) => /^na_[A-Za-z0-9_-]{8,64}$/.test(k);

export function packageManager(app: Pick<App, "has">): PackageManager {
  if (app.has("pnpm-lock.yaml")) return "pnpm";
  if (app.has("yarn.lock")) return "yarn";
  if (app.has("bun.lockb") || app.has("bun.lock")) return "bun";
  return "npm";
}
export const installCommand = (pm: PackageManager, pkg = PACKAGE): [string, string[]] => pm === "npm" ? ["npm", ["install", pkg]] : [pm, ["add", pkg]];

const first = (app: App, paths: string[]) => paths.find(p => app.has(p));

export function framework(app: App): Framework | null {
  const deps = { ...app.pkg.dependencies, ...app.pkg.devDependencies };
  const has = (d: string) => d in deps;
  if (has("next")) return first(app, ["app/layout.tsx", "app/layout.jsx", "app/layout.js", "src/app/layout.tsx", "src/app/layout.jsx", "src/app/layout.js"]) ? "next-app" : "next-pages";
  if (has("nuxt")) return "nuxt";
  if (has("@sveltejs/kit")) return "sveltekit";
  if (has("astro")) return "astro";
  if (has("gatsby")) return "gatsby";
  if (Object.keys(deps).some(d => d.startsWith("@remix-run/")) || ((has("react-router") || has("@react-router/dev")) && first(app, ["app/root.tsx", "app/root.jsx"]))) return "remix";
  if (has("vue")) return "vue";
  if (has("react")) return "react";
  return null;
}

/**
 * Adds an import after the file's last import, or at its top below any directive ("use client"). An import that runs
 * over several lines (`import {` … `} from "x"`) ends at its closing brace; a one-line import ends on its own line,
 * with or without a semicolon.
 */
function addImport(text: string, line: string) {
  const lines = text.split("\n");
  let last = -1;
  for (let i = 0; i < lines.length; i++) {
    if (!/^import[\s{"']/.test(lines[i]!)) continue;
    let end = i;
    if (lines[i]!.includes("{") && !lines[i]!.includes("}")) while (end < lines.length - 1 && !lines[end]!.includes("}")) end++;
    last = end; i = end;
  }
  if (last < 0) while (last + 1 < lines.length && /^\s*(["'])use [a-z ]+\1;?\s*$/.test(lines[last + 1]!)) last++;
  lines.splice(last + 1, 0, line);
  return lines.join("\n");
}

/**
 * Puts `what` just inside the closing tag (`</body>`): on its own line before it when the tag starts a line, at that
 * line's indentation plus one step; on the same line, right before it, when it doesn't (create-next-app 16 writes
 * `<body className="…">{children}</body>` on one line). Either way it lands inside the element, never above `return`.
 */
function beforeClose(text: string, close: string, what: string) {
  const lines = text.split("\n"), i = lines.findIndex(l => l.includes(close));
  if (i < 0) return null;
  const line = lines[i]!;
  if (line.trimStart().startsWith(close)) lines.splice(i, 0, (line.match(/^\s*/)?.[0] ?? "") + "  " + what);
  else { const at = line.indexOf(close); lines[i] = line.slice(0, at) + what + line.slice(at); }
  return lines.join("\n");
}

const MANUAL: Record<Framework, (k: string) => string> = {
  "next-app": k => `In app/layout.tsx: import { Analytics } from "${PACKAGE}/next"; and put <Analytics project="${k}" /> inside <body>.`,
  "next-pages": k => `In pages/_app.tsx: import { Analytics } from "${PACKAGE}/next"; and render <Analytics project="${k}" /> next to <Component {...pageProps} />.`,
  remix: k => `In app/root.tsx: import { Analytics } from "${PACKAGE}/react"; and put <Analytics project="${k}" /> inside <body>.`,
  react: k => `Once at your app's root: import { Analytics } from "${PACKAGE}/react"; and render <Analytics project="${k}" />.`,
  vue: k => `In src/main.ts: import { nextanalytica } from "${PACKAGE}/vue"; and createApp(App).use(nextanalytica, { project: "${k}" }).`,
  nuxt: k => `In nuxt.config.ts: modules: ["${PACKAGE}/nuxt"], and nextanalytica: { project: "${k}" }.`,
  sveltekit: k => `In src/routes/+layout.svelte: <script> import { inject } from "${PACKAGE}/sveltekit"; inject({ project: "${k}" }); </script>.`,
  astro: k => `In your base layout: import Analytics from "${PACKAGE}/astro"; in its frontmatter, and <Analytics project="${k}" /> inside <head>.`,
  gatsby: k => `In gatsby-config.js: plugins: [{ resolve: "${PACKAGE}/gatsby", options: { project: "${k}" } }].`,
};

export function plan(app: App, key: string): Plan {
  const fw = framework(app);
  if (!fw) return { ok: false, framework: null, why: "No Next.js, React, Remix, Vue, Nuxt, SvelteKit, Astro or Gatsby in package.json.", byHand: `Add this line to every page's <head>: <script async src="https://t.nextanalytica.app/t.js" data-project="${key}"></script>` };
  const fail = (why: string): Plan => ({ ok: false, framework: fw, why, byHand: MANUAL[fw](key) });
  const done = (file: string, before: string | null, after: string | null): Plan => after === null ? fail(`${file} doesn't look as expected.`) : { ok: true, framework: fw, file, before, after, already: false };
  const at = (paths: string[]) => { const f = first(app, paths); return f ? { f, t: app.read(f)! } : null; };
  const tsx = (base: string) => ["tsx", "jsx", "js", "ts"].map(e => `${base}.${e}`);

  const found = (f: { f: string; t: string } | null) => f && f.t.includes(PACKAGE) ? { ok: true as const, framework: fw, file: f.f, already: true as const } : null;

  switch (fw) {
    case "next-app": case "remix": {
      const f = at(fw === "next-app" ? [...tsx("app/layout"), ...tsx("src/app/layout")] : tsx("app/root"));
      if (!f) return fail("The root layout wasn't found.");
      const a = found(f); if (a) return a;
      const withTag = beforeClose(f.t, "</body>", `<Analytics project="${key}" />`);
      return done(f.f, f.t, withTag && addImport(withTag, `import { Analytics } from "${PACKAGE}/${fw === "next-app" ? "next" : "react"}";`));
    }
    case "next-pages": {
      const f = at([...tsx("pages/_app"), ...tsx("src/pages/_app")]);
      if (!f) {
        // no custom App yet: the wizard writes the usual one
        const file = app.has("src/pages") ? "src/pages/_app.tsx" : "pages/_app.tsx";
        return done(file, null, `import type { AppProps } from "next/app";\nimport { Analytics } from "${PACKAGE}/next";\n\nexport default function App({ Component, pageProps }: AppProps) {\n  return (\n    <>\n      <Component {...pageProps} />\n      <Analytics project="${key}" />\n    </>\n  );\n}\n`);
      }
      const a = found(f); if (a) return a;
      const m = f.t.match(/<Component\s+\{\.\.\.pageProps\}\s*\/>/);
      if (!m) return fail("pages/_app doesn't render <Component {...pageProps} /> as expected.");
      return done(f.f, f.t, addImport(f.t.replace(m[0], `<>${m[0]}<Analytics project="${key}" /></>`), `import { Analytics } from "${PACKAGE}/next";`));
    }
    case "react": {
      const f = at([...tsx("src/main"), ...tsx("src/index")]);
      if (!f) return fail("src/main or src/index wasn't found.");
      const a = found(f); if (a) return a;
      const m = f.t.match(/<App\s*\/>/);
      if (!m) return fail("It doesn't render <App /> as expected.");
      return done(f.f, f.t, addImport(f.t.replace(m[0], `<><App /><Analytics project="${key}" /></>`), `import { Analytics } from "${PACKAGE}/react";`));
    }
    case "vue": {
      const f = at(["src/main.ts", "src/main.js"]);
      if (!f) return fail("src/main wasn't found.");
      const a = found(f); if (a) return a;
      if (!/createApp\(App\)/.test(f.t)) return fail("It doesn't call createApp(App) as expected.");
      return done(f.f, f.t, addImport(f.t.replace("createApp(App)", `createApp(App).use(nextanalytica, { project: "${key}" })`), `import { nextanalytica } from "${PACKAGE}/vue";`));
    }
    case "nuxt": {
      const f = at(["nuxt.config.ts", "nuxt.config.js", "nuxt.config.mjs"]);
      if (!f) return fail("nuxt.config wasn't found.");
      const a = found(f); if (a) return a;
      if (!/defineNuxtConfig\(\{/.test(f.t)) return fail("It doesn't call defineNuxtConfig({ as expected.");
      let t = f.t.replace(/defineNuxtConfig\(\{/, `defineNuxtConfig({\n  nextanalytica: { project: "${key}" },`);
      t = /modules:\s*\[/.test(t) ? t.replace(/modules:\s*\[/, `modules: ["${PACKAGE}/nuxt", `) : t.replace(/defineNuxtConfig\(\{/, `defineNuxtConfig({\n  modules: ["${PACKAGE}/nuxt"],`);
      return done(f.f, f.t, t);
    }
    case "sveltekit": {
      const file = "src/routes/+layout.svelte", t = app.read(file);
      const add = `  import { inject } from "${PACKAGE}/sveltekit";\n  inject({ project: "${key}" });`;
      if (t === null) return done(file, null, `<script>\n${add}\n</script>\n\n<slot />\n`);
      if (t.includes(PACKAGE)) return { ok: true, framework: fw, file, already: true };
      const m = t.match(/<script(\s+lang="ts")?\s*>/);
      return done(file, t, m ? t.replace(m[0], `${m[0]}\n${add}`) : `<script>\n${add}\n</script>\n\n${t}`);
    }
    case "astro": {
      const layouts = ["src/layouts", "src/components"].flatMap(d => app.list(d).filter(n => n.endsWith(".astro")).map(n => `${d}/${n}`));
      const f = [...layouts, ...app.list("src/pages").filter(n => n.endsWith(".astro")).map(n => `src/pages/${n}`)]
        .map(p => ({ f: p, t: app.read(p) ?? "" })).find(x => /<head[\s>]/.test(x.t));
      if (!f) return fail("No layout with a <head> was found.");
      const a = found(f); if (a) return a;
      const imp = `import Analytics from "${PACKAGE}/astro";`;
      let t = f.t.replace(/<head(\s[^>]*)?>/, m => `${m}\n    <Analytics project="${key}" />`);
      t = /^---\n/.test(t) ? t.replace(/^---\n/, `---\n${imp}\n`) : `---\n${imp}\n---\n${t}`;
      return done(f.f, f.t, t);
    }
    case "gatsby": {
      const f = at(["gatsby-config.js", "gatsby-config.ts", "gatsby-config.mjs"]);
      const plugin = `{ resolve: "${PACKAGE}/gatsby", options: { project: "${key}" } }`;
      if (!f) return done("gatsby-config.js", null, `module.exports = {\n  plugins: [${plugin}],\n};\n`);
      const a = found(f); if (a) return a;
      if (!/plugins:\s*\[/.test(f.t)) return fail("gatsby-config has no plugins list as expected.");
      return done(f.f, f.t, f.t.replace(/plugins:\s*\[/, `plugins: [\n    ${plugin},`));
    }
  }
}

/** A short line diff of what changes: removed lines with "-", added with "+", two lines of context. */
export function diff(before: string | null, after: string): string {
  const a = (before ?? "").split("\n"), b = after.split("\n");
  if (before === null) return b.map(l => `+ ${l}`).join("\n");
  // longest common subsequence: files here are small (a layout, a config)
  const n = a.length, m = b.length, L = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i]![j] = a[i] === b[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
  const ops: [" " | "-" | "+", string][] = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { ops.push([" ", a[i]!]); i++; j++; }
    else if (j < m && (i >= n || L[i]![j + 1]! >= L[i + 1]![j]!)) { ops.push(["+", b[j]!]); j++; }
    else { ops.push(["-", a[i]!]); i++; }
  }
  const keep = new Set<number>();
  ops.forEach(([o], k) => { if (o !== " ") for (let x = k - 2; x <= k + 2; x++) keep.add(x); });
  const out: string[] = [];
  let gap = false;
  ops.forEach(([o, l], k) => { if (keep.has(k)) { out.push(`${o} ${l}`); gap = false; } else if (!gap) { out.push("  …"); gap = true; } });
  return out.join("\n");
}
