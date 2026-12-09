/**
 * The project's tag and how to add it: the script line, frameworks, the packages, the app SDK and the AI crawler senders.
 */
import { isDevHost } from "@nextanalytica/core/devhosts";
import { OUR_HOSTS } from "@nextanalytica/core/hosts";
import { type Kit, project, ro } from "./kit.ts";

export function registerTagTools(k: Kit) {
  const { s, d, run, now } = k;
  s.registerTool("get_tag", {
    title: "Get tag",
    description: "The project's tag and how to add it: the script line, where it goes in common frameworks (Next.js, React, Vue, Nuxt, SvelteKit, Astro, plain HTML), whether each domain has been seen, how consent and identify work, and how to add the AI crawler sender (Cloudflare, Next.js, WordPress) that counts the AI crawlers the tag can't see.",
    inputSchema: { project }, annotations: ro,
  }, async a => run("get_tag", a.project, "read", async p => {
    const l = await d.store.load(p.id, now());
    const key = l.project.pixel_key;
    const h = d.install ?? OUR_HOSTS; // a self-host's snippets name its own tag host, never ours
    // any other tag host: every package line carries it, or the key would go to ours; and no WordPress sender (the plugin has our host built in)
    const named = h.tag !== OUR_HOSTS.tag;
    const script = `<script async src="${h.tag}/t.js" data-project="${key}"></script>`;
    const state = (at: Date | null) => at ? `live since ${at.toISOString().slice(0, 10)}` : "not seen yet";
    const domains = [...(l.project.domain ? [{ domain: l.project.domain, status: state(l.project.verified_at) }] : []),
      ...(await d.store.domains(p.id)).map(x => ({ domain: x.domain, status: state(x.verified_at) }))];
    const local = (await d.store.setupSeen(p.id)).filter(x => x.source === "browser" && isDevHost(x.host)).map(x => ({ host: x.host, last_seen: x.last_seen }));
    return {
      status: !l.project.domain && !domains.length ? "no address yet: the agent adds it with add_domain when the app is deployed."
        : l.project.verified_at ? state(l.project.verified_at) : "not seen yet: the first page view with this tag proves the site is yours. Until then nothing is stored.",
      ...(d.wizard ? { wizard: `npx -y @nextanalytica/wizard@latest ${key} --yes`, check: `npx -y @nextanalytica/wizard@latest check ${key}` } : {}),
      local,
      domains,
      script,
      where: "In the <head> of every page. Single-page navigation is counted on its own. The same line works on subdomains; an extra domain is verified by its own first page view.",
      release: "Set the line's data-release to the build's commit, so check_release can compare this deploy with the one before. The host gives the commit in a build variable: VERCEL_GIT_COMMIT_SHA on Vercel, COMMIT_REF on Netlify, CF_PAGES_COMMIT_SHA on Cloudflare Pages, GITHUB_SHA in GitHub Actions. On Vercel, read the framework-prefixed copy directly: NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA (Next.js), VITE_VERCEL_GIT_COMMIT_SHA (Vite), PUBLIC_VERCEL_GIT_COMMIT_SHA (SvelteKit, Astro), NUXT_ENV_VERCEL_GIT_COMMIT_SHA (Nuxt). Elsewhere, set the variable the framework line names from the host's in the build command, for example VITE_COMMIT_SHA=$COMMIT_REF npm run build on Netlify, $CF_PAGES_COMMIT_SHA on Cloudflare Pages, $GITHUB_SHA in GitHub Actions. A label is up to 80 letters, digits and . _ : + / @ -; a commit fits.",
      release_note: "No build variables here: call mark_release after each deploy.",
      frameworks: {
        html: "Paste the script line into the <head> of every page, or of the shared layout or template.",
        next: `app/layout.tsx: import Script from "next/script", then <Script src="${h.tag}/t.js" data-project="${key}" data-release={process.env.NEXT_PUBLIC_COMMIT_SHA} strategy="afterInteractive" /> inside <body>. Pages Router: the same in pages/_app.tsx. On Vercel, read NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA instead.`,
        react_vite_vue_svelte: `index.html: the script line inside <head>, with data-release="%VITE_COMMIT_SHA%"; set VITE_COMMIT_SHA to the commit when you build.`,
        nuxt: `nuxt.config.ts: app: { head: { script: [{ src: "${h.tag}/t.js", async: true, "data-project": "${key}", "data-release": process.env.COMMIT_SHA }] } }; set COMMIT_SHA to the commit when you build.`,
        sveltekit: `src/app.html: the script line inside <head>, with data-release="%sveltekit.env.PUBLIC_COMMIT_SHA%"; set PUBLIC_COMMIT_SHA to the commit when you build; on a Node adapter it is read when the page renders, so set it on the server too.`,
        astro: "The shared layout's <head> (for example src/layouts/Layout.astro): the script line, with is:inline and data-release={import.meta.env.PUBLIC_COMMIT_SHA}; set PUBLIC_COMMIT_SHA to the commit when you build.",
        remix_react_router: "app/root.tsx: the script line inside <head> in the Layout or root component, with data-release={import.meta.env.VITE_COMMIT_SHA}; set VITE_COMMIT_SHA to the commit when you build. Needs the Vite-based setup.",
      },
      ...(d.tagPackage ? { package: {
        install: "npm install @nextanalytica/tag (or yarn add, pnpm add, bun add). The components add the same script line; use one or the other, not both.",
        next: `app/layout.tsx: import { Analytics } from "@nextanalytica/tag/next", then <Analytics project="${key}"${named ? ` api_host="${h.tag}"` : ""} /> inside <body>. Pages Router: pages/_app.tsx.`,
        react_remix_react_router: `The app root (app/root.tsx in Remix and React Router): import { Analytics } from "@nextanalytica/tag/react", then <Analytics project="${key}"${named ? ` api_host="${h.tag}"` : ""} />.`,
        vue: `src/main.ts: import { nextanalytica } from "@nextanalytica/tag/vue", then createApp(App).use(nextanalytica, { project: "${key}"${named ? `, api_host: "${h.tag}"` : ""} }).`,
        nuxt: `nuxt.config.ts: modules: ["@nextanalytica/tag/nuxt"], nextanalytica: { project: "${key}"${named ? `, api_host: "${h.tag}"` : ""} }.`,
        sveltekit: `src/routes/+layout.svelte: import { inject } from "@nextanalytica/tag/sveltekit"; inject({ project: "${key}"${named ? `, api_host: "${h.tag}"` : ""} }).`,
        astro: `The base layout's <head>: import Analytics from "@nextanalytica/tag/astro", then <Analytics project="${key}"${named ? ` api_host="${h.tag}"` : ""} />.`,
        gatsby: `gatsby-config.js: plugins: [{ resolve: "@nextanalytica/tag/gatsby", options: { project: "${key}"${named ? `, api_host: "${h.tag}"` : ""} } }].`,
        other: `import nextanalytica from "@nextanalytica/tag"; nextanalytica.init("${key}"${named ? `, { api_host: "${h.tag}" }` : ""}).`,
        release: "Each component and init take a `release` option: the same build variable as the framework lines above, for example release={process.env.NEXT_PUBLIC_COMMIT_SHA}.",
      } } : {}),
      ...(d.rnPackage ? { app: {
        install: "Expo: npx expo install @nextanalytica/react-native expo-application expo-device @react-native-async-storage/async-storage. React Native without Expo: npm install @nextanalytica/react-native @react-native-async-storage/async-storage. Only the package is required; the others fill in the app's id, version, device and a kept queue.",
        provider: `At the app's root: import { NextanalyticsProvider } from "@nextanalytica/react-native", then <NextanalyticsProvider projectKey="${key}" apiHosts={["api.example.com"]}>{app}</NextanalyticsProvider>, with apiHosts your API's hosts (failed requests to them are reported; none by default). Outside React: init("${key}", options). Call consent("granted") or consent("denied") at every launch, from the answer the app's consent screen keeps (the SDK doesn't remember it); identify(userId, properties) after sign-in and reset() on sign-out; track(name, properties) for events. Development builds (__DEV__, simulators) go to dev_report and are never stored; set the release option to the build's commit, or leave it for version+build.`,
        react_navigation: `import { useNavigationContainerRef } from "@react-navigation/native"; import { useNextanalyticsNavigation } from "@nextanalytica/react-native"; inside the root component (App): const ref = useNavigationContainerRef(); useNextanalyticsNavigation(ref); and it renders <NavigationContainer ref={ref}>.`,
        expo_router: `app/_layout.tsx: import { useNextanalyticsExpoRouter } from "@nextanalytica/react-native"; call useNextanalyticsExpoRouter() once in the root layout.`,
        add_app: "Call add_app once per platform, with the iOS bundle identifier and the Android application id (app.json: ios.bundleIdentifier and android.package). Batches from an app the project doesn't know are dropped.",
      } } : (await d.store.apps(p.id)).length ? { app_note: "The React Native SDK isn't published yet." } : {}),
      // AI crawlers never run the tag: a sender on the site's own server or CDN passes their requests on (packages/tag, the WordPress plugin)
      crawlers: {
        why: "AI crawlers (ChatGPT, Claude, Perplexity and others) never run the tag, so without a sender they aren't counted at all. A sender on the site's server or CDN passes each AI crawler's request to nextanalytica after the site has answered; people's requests are never sent.",
        key: "It needs a server key: call make_server_key and keep it in an env variable or a secret, never in a committed file.",
        pick: `Use one sender per site, or every hit counts twice. Pick by where the site is served from: a Cloudflare Worker works for any site whose DNS record Cloudflare proxies; a Next.js app can use its middleware;${named ? "" : " WordPress uses the plugin."} Ask the person before you deploy it.`,
        ...(d.tagPackage ? {
          cloudflare: `A Worker in its own folder: pnpm add @nextanalytica/tag wrangler; ${named ? `src/worker.ts holds import { crawlerWorker } from \"@nextanalytica/tag/cloudflare/crawlers\"; export default crawlerWorker({ apiHost: \"${h.tag}\" });` : "src/worker.ts holds the one line export { default } from \"@nextanalytica/tag/cloudflare/crawlers\";"} wrangler.toml has the Worker's name, main = \"src/worker.ts\" and today's compatibility_date. Run pnpm wrangler deploy, then pnpm wrangler secret put NEXTANALYTICA_SERVER_KEY. The person then adds the route example.com/* (their domain) in the Cloudflare dashboard, under Workers & Pages, the Worker, Settings, Domains & Routes, and sets it to fail open, so the free plan's daily request limit can never take the site down.`,
          next: `middleware.ts: import { sendCrawlerHit } from \"@nextanalytica/tag/next/crawlers\", then in middleware(req, event) call sendCrawlerHit(req, event, { serverKey: process.env.NEXTANALYTICA_SERVER_KEY${named ? `, apiHost: \"${h.tag}\"` : ""} }) before returning. Read the key in the app's own middleware.ts, as written, so Next.js passes it. Set NEXTANALYTICA_SERVER_KEY on the host. An existing middleware keeps what it does: add the call at its top. A page served from a CDN cache never reaches middleware.`,
        } : {}),
        ...(named ? {} : { wordpress: "The nextanalytica plugin, 1.2.0 or later: Settings, nextanalytica, Server key, or wp nextanalytica server-key <key>. A page served from a full-page cache never reaches WordPress: for a cached site, use the Cloudflare Worker." }),
        check: "After it is deployed, call check_setup: crawlers.senders names the sender once its first hit arrives, which can take hours or days, since crawlers come when they come.",
        docs: "https://nextanalytica.app/docs/tracking/ai-crawlers",
      },
      consent: "Without consent the tag counts page views cookieless: no cookie, nothing kept across visits, nobody identified. After the visitor agrees, call nextanalytica.consent(true) to recognise returning visitors; then identify(userId, properties) when someone signs in, and reset() on sign-out. To count nothing until consent, add data-cookieless=\"off\" to the line.",
      next_step: "After adding it and deploying, open the site once, then call get_tag again: the domain turns live within about a minute. Visits are stored from the next page view on.",
    };
  }));
}
