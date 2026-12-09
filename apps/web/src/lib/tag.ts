/**
 * How the tag gets on a site (§7.10, A30): the platform list, framework snippets and where to paste the line, as the
 * prototype has them. Only the project's own token goes in; the tag line itself comes from the API.
 */
import { setupMarkdown } from "@nextanalytica/core/agent-setup";
export const API_HOST = "https://t.nextanalytica.app";
export const MCP_URL = "https://mcp.nextanalytica.app/mcp";
/** Cursor's own install link for a remote MCP server (its deeplink format): the page menu, setup.md and the Cursor page use this one. */
export const CURSOR_INSTALL = `cursor://anysphere.cursor-deeplink/mcp/install?name=nextanalytica&config=${btoa(JSON.stringify({ url: MCP_URL }))}`;
/** VS Code's server entry: what `code --add-mcp` takes and its install link carries (its mcp.json has the same, keyed by name). */
export const VSCODE_SERVER = { name: "nextanalytica", type: "http", url: MCP_URL };
/** VS Code's own install link (vscode:mcp/install), through its web redirect so a page can link to it. */
export const VSCODE_INSTALL = `https://vscode.dev/redirect?url=${encodeURIComponent(`vscode:mcp/install?${encodeURIComponent(JSON.stringify(VSCODE_SERVER))}`)}`;
/**
 * How each agent adds the MCP server, one line each (the landing's install block and the home page for agents). Checked
 * 2026-11-24: Claude Code and Codex (added and signed in), VS Code (`--add-mcp` writes the docs' mcp.json); Cursor from
 * its docs. The docs pages say the same (web test).
 */
export const INSTALL: { key: string; name: string; text: string; then: string; link?: { label: string; href: string } }[] = [
  { key: "claude-code", name: "Claude Code", text: `claude mcp add --scope user --transport http nextanalytica ${MCP_URL}`, then: "Then run /mcp and sign in to nextanalytica." },
  { key: "claude-app", name: "Claude app", text: MCP_URL, then: "Settings, Connectors, Add custom connector: paste the address, then Connect." },
  { key: "cursor", name: "Cursor", text: MCP_URL, link: { label: "Add to Cursor", href: CURSOR_INSTALL }, then: "Or add the address as a remote MCP server in Cursor's MCP settings." },
  { key: "codex", name: "Codex", text: `codex mcp add nextanalytica --url ${MCP_URL}`, then: "Codex opens your browser to sign in right away." },
  { key: "vscode", name: "VS Code", text: `code --add-mcp '${JSON.stringify(VSCODE_SERVER)}'`, link: { label: "Add to VS Code", href: VSCODE_INSTALL }, then: "Then start it in agent mode and sign in when VS Code asks." },
];
/** Where people add a project (the dashboard). */
export const APP_URL = "https://dash.nextanalytica.app";

type Kind = "web" | "sdk" | "paste";
// Platform list: web only for now (owner, 2026-11-16). web = tag line or SDK tabs, sdk = the JS package, paste = the tag line somewhere
export const PLATFORMS: [string, [string, string, Kind][]][] = [
  ['Popular', [['web', 'HTML', 'web'], ['nextjs', 'Next.js', 'sdk'], ['remix', 'Remix', 'sdk'], ['react', 'React', 'sdk'], ['svelte', 'SvelteKit', 'sdk'], ['nuxt', 'Nuxt', 'sdk'], ['astro', 'Astro', 'sdk'], ['vue', 'Vue.js', 'sdk']]],
  ['Web', [['angular', 'Angular', 'sdk'], ['bubble', 'Bubble', 'paste'], ['docusaurus', 'Docusaurus', 'paste'], ['framer', 'Framer', 'paste'], ['gatsby', 'Gatsby', 'sdk'], ['gtm', 'Google Tag Manager', 'paste'], ['react-router', 'React Router', 'sdk'], ['shopify', 'Shopify', 'paste'], ['tanstack', 'TanStack Start', 'sdk'], ['webflow', 'Webflow', 'paste'], ['woocommerce', 'WooCommerce', 'paste'], ['wordpress', 'WordPress', 'paste']]],
];
export const PLAT: Record<string, { nm: string; kind: Kind }> = Object.fromEntries(PLATFORMS.flatMap(([, l]) => l.map(([id, nm, kind]) => [id, { nm, kind }])));

/** The install's own tag host, where the package reads it (`api_host`): only a self-host passes one; the cloud's is the default. */
const attr = (h?: string) => h ? ` api_host="${h}"` : "";
const opt = (h?: string) => h ? `, api_host: '${h}'` : "";

// framework components: the package renders the same external tag (A21) and counts client-side navigation
export const FW: Record<string, { file: string; note?: string; code: (t: string, apiHost?: string) => string }> = {
  nextjs: { file: 'app/layout.tsx', note: 'App Router. On the Pages Router use pages/_app.tsx.', code: (t: string, h?: string) => `import { Analytics } from '@nextanalytica/tag/next'

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        {children}
        <Analytics project="${t}"${attr(h)} />
      </body>
    </html>
  )
}` },
  react: { file: 'src/App.tsx', code: (t: string, h?: string) => `import { Analytics } from '@nextanalytica/tag/react'

export default function App() {
  return (
    <>
      {/* your app */}
      <Analytics project="${t}"${attr(h)} />
    </>
  )
}` },
  remix: { file: 'app/root.tsx', code: (t: string, h?: string) => `import { Analytics } from '@nextanalytica/tag/react'

// inside <body>, next to <Scripts />
<Analytics project="${t}"${attr(h)} />` },
  'react-router': { file: 'app/root.tsx', code: (t: string, h?: string) => `import { Analytics } from '@nextanalytica/tag/react'

// inside <body>, next to <Scripts />
<Analytics project="${t}"${attr(h)} />` },
  vue: { file: 'src/main.ts', code: (t: string, h?: string) => `import { createApp } from 'vue'
import { nextanalytica } from '@nextanalytica/tag/vue'
import App from './App.vue'

createApp(App).use(nextanalytica, { project: '${t}'${opt(h)} }).mount('#app')` },
  nuxt: { file: 'nuxt.config.ts', code: (t: string, h?: string) => `export default defineNuxtConfig({
  modules: ['@nextanalytica/tag/nuxt'],
  nextanalytica: { project: '${t}'${opt(h)} },
})` },
  svelte: { file: 'src/routes/+layout.svelte', note: 'SvelteKit.', code: (t: string, h?: string) => `<script>
  import { inject } from '@nextanalytica/tag/sveltekit'
  inject({ project: '${t}'${opt(h)} })
</script>

<slot />` },
  astro: { file: 'src/layouts/Layout.astro', code: (t: string, h?: string) => `---
import Analytics from '@nextanalytica/tag/astro'
---
<html>
  <head><Analytics project="${t}"${attr(h)} /></head>
  <body><slot /></body>
</html>` },
  gatsby: { file: 'gatsby-config.js', code: (t: string, h?: string) => `module.exports = {
  plugins: [{ resolve: '@nextanalytica/tag/gatsby', options: { project: '${t}'${opt(h)} } }],
}` },
};
export const PASTE_WHERE: Record<string, string> = {
  bubble: 'Settings → SEO / metatags → Script/meta tags in header. Paste the tag line, then deploy.',
  framer: 'Project Settings → Custom Code → Add Script. Paste the tag line, place it in the head on all pages, set it to run once, then publish.',
  webflow: 'Site settings → Custom code → Head code. Paste the tag line, save, publish.',
  wordpress: 'Install the nextanalytica plugin, or paste the tag line into your theme’s header (Appearance → Theme file editor → header.php, before </head>).',
  shopify: 'Online Store → Themes → Edit code → theme.liquid. Paste the tag line before </head>, save. For paid orders by channel, connect Shopify in Connections.',
  docusaurus: 'Add the tag line to headTags in docusaurus.config.js.',
  woocommerce: 'Install the nextanalytica plugin for WordPress; it adds the tag to every shop page and sends orders as events.',
  gtm: 'New tag → Custom HTML → paste the tag line → trigger: All pages → publish.',
};
/** Where to paste the tag line: on a self-host, never a plugin, app or connection that has our host built in. */
export const pasteWhere = (id: string, selfHosted: boolean): string | undefined => {
  if (!selfHosted) return PASTE_WHERE[id];
  if (id === "wordpress") return "Paste the tag line into your theme’s header (Appearance → Theme file editor → header.php, before </head>).";
  if (id === "woocommerce") return "Paste the tag line into your theme’s header (Appearance → Theme file editor → header.php, before </head>), as for WordPress.";
  if (id === "shopify") return "Online Store → Themes → Edit code → theme.liquid. Paste the tag line before </head>, save.";
  return PASTE_WHERE[id];
};

/** How a server sends events with a server key, to the install's tag host (ours by default). */
export const serverKeyExample = (key: string, tag = API_HOST) =>
  `curl -X POST ${tag}/s \\\n  -H "Authorization: Bearer ${key}" -H "Content-Type: application/json" \\\n  -d '{"events":[{"type":"order","user_id":"u_42","value":49,"currency":"EUR","ref":"A-1001"}]}'`;

export const PM = { npm: "npm install @nextanalytica/tag@1", yarn: "yarn add @nextanalytica/tag@1", pnpm: "pnpm add @nextanalytica/tag@1", bun: "bun add @nextanalytica/tag@1" };
export type Pm = keyof typeof PM;

export const sdkInit = (token: string, apiHost?: string) => `import nextanalytica from '@nextanalytica/tag'

nextanalytica.init('${token}'${apiHost ? `, { api_host: '${apiHost}' }` : ""})`;

/**
 * The setup message: connects an agent to nextanalytica once (the connection is the person's, for all their projects),
 * then reads this project. Every agent signs in in the browser: a key in a client's settings stops it from ever
 * offering the sign-in again, so when that key is revoked the client is stuck. Safe to paste again into an agent that
 * is already connected: it checks first, never removes a working server, and repairs one that is there but doesn't
 * work (its key revoked or expired: a 401, or only the `reconnect` tool the MCP server gives such a key).
 */
export const onboardText = (domain: string, o: { mcp?: string; app?: string; wizard?: boolean; mobile?: boolean } = {}) => {
  const { mcp = MCP_URL, app = APP_URL, wizard = true, mobile = true } = o;
  return `Connect yourself to nextanalytica, the analytics for ${domain}.
1. Check first: if you already have the nextanalytica tools (get_context, list_projects), go straight to step 3. Never remove or add again a nextanalytica server that works.
2. Only if you don't have them:
   If a nextanalytica server is there but doesn't work (a 401, or only a reconnect tool: its key was revoked or expired), remove it first: claude mcp remove nextanalytica (in the Claude app: Settings, Connectors, remove it).
   In Claude Code: claude mcp add --scope user --transport http nextanalytica ${mcp}, then tell me to run /mcp and sign in.
   In the Claude app: tell me in one line: Settings, Connectors, Add custom connector, paste ${mcp}, Connect.
   Cursor, Codex and other agents: add ${mcp} as a remote MCP server; it opens the sign-in in my browser.
   Then wait until I say I'm in.
   A server added now shows its tools only in a new session. Once it is connected (claude mcp list says Connected), tell me in one line: start a new session and say "Call get_context for ${domain}". Stop there.
3. Call get_context for ${domain} and tell me in two lines what you see: whether the tag is live and since when, and one number worth knowing. If ${domain} isn't among my projects, name the ones you see and stop there.
If the tag isn't live yet, set the project up with these steps (the project exists: don't create another); ask before you commit or deploy:
${setupMarkdown(mcp, app, { wizard, mobile }).slice(2).map(l => l.replace(/^\d+\. /, "- ")).join("\n")}
From then on, call get_context before each answer about the site.`;
};

/**
 * A key, for where nobody can sign in in a browser (a server, a script, a client without OAuth): the header to set,
 * shown once. Where a browser is at hand, the setup message's sign-in is the better way.
 */
export const keyText = (key: string, mcp = MCP_URL) => `A nextanalytica key, for an agent or a script where there's no browser to sign in (shown once, keep it out of files you commit):
Authorization: Bearer ${key}
In Claude Code on a server: claude mcp add --scope user --transport http nextanalytica ${mcp} --header "Authorization: Bearer ${key}"
It lasts 90 days. Where a browser is at hand, sign in instead: a client with a key in its settings won't offer the sign-in again.`;

/**
 * For a person whose agent is already connected: the project only, nothing to install, no new key. If this agent turns
 * out not to have the tools (another computer, another app), it says where to get a setup message instead of guessing.
 */
export const askText = (domain: string) => `Use nextanalytica for ${domain}.
If you have the nextanalytica tools, call get_context for ${domain} and tell me in two lines what you see: whether the tag is live and since when, and one number worth knowing. Call get_context again before each answer about the site.
If you don't have them, don't install anything: tell me to open Site in nextanalytica and copy Install with your agent there.`;
