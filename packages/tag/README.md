# @nextanalytica/tag

The [nextanalytica](https://nextanalytica.app) tag for JavaScript apps. One component per framework, and the same
external script underneath every one of them:

```html
<script async src="https://t.nextanalytica.app/t.js" data-project="na_…"></script>
```

The package doesn't bundle a tracker. It adds that line once and passes your calls to it, so your CSP needs only our
host, and the numbers are the same however the tag was installed. Page views on client-side navigation
(`pushState`, `replaceState`, `popstate`) are counted by the tag itself, with no router code.

Your project key (`na_…`) is in nextanalytica, under Tracking.

The full guide is in the docs: [installation](https://nextanalytica.app/docs/tracking/installation), [the tag's API](https://nextanalytica.app/docs/reference/tag-api).

```sh
npm install @nextanalytica/tag
```

## Frameworks

**Next.js**: `app/layout.tsx` (App Router) or `pages/_app.tsx` (Pages Router)

```tsx
import { Analytics } from "@nextanalytica/tag/next";

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        {children}
        <Analytics project="na_…" />
      </body>
    </html>
  );
}
```

**React, Remix, React Router**: once at the app's root (`app/root.tsx` in Remix and React Router)

```tsx
import { Analytics } from "@nextanalytica/tag/react";

<Analytics project="na_…" />
```

**Vue**: `src/main.ts`

```ts
import { nextanalytica } from "@nextanalytica/tag/vue";

createApp(App).use(nextanalytica, { project: "na_…" }).mount("#app");
```

**Nuxt**: `nuxt.config.ts`. The line goes in every page's server-rendered `<head>`.

```ts
export default defineNuxtConfig({
  modules: ["@nextanalytica/tag/nuxt"],
  nextanalytica: { project: "na_…" },
});
```

**SvelteKit**: `src/routes/+layout.svelte`

```svelte
<script>
  import { inject } from "@nextanalytica/tag/sveltekit";
  inject({ project: "na_…" });
</script>

<slot />
```

**Astro**: the base layout's `<head>`. It renders the line itself, so static pages need no client JavaScript.

```astro
---
import Analytics from "@nextanalytica/tag/astro";
---
<head><Analytics project="na_…" /></head>
```

**Gatsby**: `gatsby-config.js`

```js
module.exports = {
  plugins: [{ resolve: "@nextanalytica/tag/gatsby", options: { project: "na_…" } }],
};
```

**Any other app**

```ts
import nextanalytica from "@nextanalytica/tag";

nextanalytica.init("na_…");
```

## Your own events, consent and people

```ts
import { track, order, consent, identify, group, setPersonProperties, reset, heardFrom } from "@nextanalytica/tag";

track("signup", { plan: "pro" });
order({ ref: "A-1001", value: 49, currency: "EUR" });
heardFrom("ChatGPT told me"); // their answer to "How did you hear about us?"
consent(true);          // from your cookie banner; until a yes, no cookie and no id
identify("user_42");    // your own user id after sign-in, never an email
group("company", "acme", { plan: "pro" });
reset();                // on sign-out
```

Calls made before the tag has loaded wait and go in order. On the server they do nothing. `heardFrom(answer)` is
`track("heard_from", { answer })`: your agent sees the people whose answer names an AI assistant, more in
https://nextanalytica.app/docs/tracking/custom-events.

## Events from your servers

What only your servers know (a payment confirmed, a signup approved) goes straight to nextanalytica with a server key:
in nextanalytica, Tracking, Keys, "Server key". It's shown once; keep it on your servers, never in a page.

```sh
curl -X POST https://t.nextanalytica.app/s \
  -H "Authorization: Bearer nask_…" -H "Content-Type: application/json" \
  -d '{"events":[{"type":"order","user_id":"u_42","value":49,"currency":"EUR","ref":"A-1001"}]}'
```

Each event is `order` (with `value`, `currency`, `ref`) or `custom` (with `name` and up to 10 string `props`), and
`user_id` is your own user id, the same one you pass to `identify`. Up to 50 events a request. They belong to no visit:
your agent sees them as events, and as conversions under the channel "Server".

## AI crawler hits from Cloudflare: `@nextanalytica/tag/cloudflare/crawlers`

A Cloudflare Worker that sends the requests of AI crawlers (GPTBot, ChatGPT-User, ClaudeBot and the rest) to
nextanalytica with your server key, after your site has answered. Your site's response is returned as it is, and a send
that fails never touches it. In your Worker's `src/worker.ts`:

```ts
export { default } from "@nextanalytica/tag/cloudflare/crawlers";
```

Store the key as the secret `NEXTANALYTICA_SERVER_KEY`, and set the route to fail open. The steps are at
https://nextanalytica.app/docs/tracking/ai-crawlers.

## AI crawler hits from Next.js: `@nextanalytica/tag/next/crawlers`

Sends the requests of AI crawlers to nextanalytica with your server key, from your `middleware.ts`, after your site has
answered. The hit has no status: middleware runs before the route. A send that fails never touches your response.

```ts
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { sendCrawlerHit } from "@nextanalytica/tag/next/crawlers";

export function middleware(req: NextRequest, event: NextFetchEvent) {
  sendCrawlerHit(req, event, { serverKey: process.env.NEXTANALYTICA_SERVER_KEY });
  return NextResponse.next();
}
```

Store the key as `NEXTANALYTICA_SERVER_KEY` and pass it from your own `middleware.ts`, as above: Next.js gives
middleware the environment variables it finds written in your code, and on Vercel's Edge runtime a read from inside a
package may not be one of them.

The address: on Vercel and Netlify the sender sends the address the platform sets. Anywhere else it sends none, and
hits are stored as `unknown`. It never sends `x-forwarded-for`, which a client can write. Behind a proxy that overwrites
a header with the client's address, pass `ip: (req) => req.headers.get("x-real-ip") ?? undefined` (or that header's
name). Use one sender per site: two senders count each hit twice. The steps are at
https://nextanalytica.app/docs/tracking/ai-crawlers.

## Returning visitors in Safari: `@nextanalytica/tag/server`

After a visitor's yes, the tag keeps one id for them, `na_id`, in a cookie on your site's own domain, so `www.` and
`app.` are one visitor. Safari keeps a cookie that a script writes for 7 days at most, so a visitor who comes back
after two weeks counts as new. A cookie your own server sets keeps its full time: `renew` renews `na_id` on every page
your server sends, for 13 months. It only renews an id the tag already made after consent, never sets one of its own,
and marks it with `na_s`, so the tag leaves the cookie to your server.

Next.js, `middleware.ts`:

```ts
import { NextResponse, type NextRequest } from "next/server";
import { renew } from "@nextanalytica/tag/server";

export function middleware(req: NextRequest) {
  const res = NextResponse.next();
  renew(req, res.headers);
  return res;
}
```

SvelteKit, `src/hooks.server.ts`:

```ts
import { renew } from "@nextanalytica/tag/server";

export const handle = async ({ event, resolve }) => {
  const res = await resolve(event);
  renew(event.request, res.headers);
  return res;
};
```

Any other server: `renewCookies(cookieHeader, host)` returns the `Set-Cookie` values to add to a page's response.

```js
import { renewCookies } from "@nextanalytica/tag/server";

app.use((req, res, next) => {
  if (req.accepts("html")) res.append("Set-Cookie", renewCookies(req.headers.cookie, req.headers.host));
  next();
});
```

`renew` acts on pages only, not on images, scripts or API calls. Pass `{ secure: false }` only for plain `http://`
on your own machine. The cookie must come from the server that answers for your site's address: Safari still keeps a
cookie for 7 days when it comes from a server at another company's address. More: [subdomains, domains and Safari](https://nextanalytica.app/docs/tracking/cross-domain).

## Content Security Policy

The tag loads its scripts from `https://t.nextanalytica.app` and sends events back to the same host, so a site with a
CSP needs that host in two directives (each falls back to `default-src` when it isn't set):

```
script-src  https://t.nextanalytica.app
connect-src https://t.nextanalytica.app
```

With `'strict-dynamic'` in `script-src`, host sources are ignored: give our `<script>` tag the page's nonce instead.
Both the header and a `<meta http-equiv="Content-Security-Policy">` count; every policy must allow it. In
nextanalytica, Tracking's Check now reads your site's policy and names the lines it is missing.

## Options

Every component and `init` take the same options:

| Option | What it does |
|---|---|
| `consent: "granted"` | Your banner already said yes: ids are kept from the first page view |
| `cookieless: true` | Count without asking for consent, and keep nothing on the device |
| `vitals: "all"` | Measure Web Vitals on every page view instead of a sample |
| `search: ["q"]` | The URL parameters that hold your site search's query |
| `domains: ["pay.example"]` | Your other domains in this project: after consent, a link to one of them carries the visitor (two minutes) |
| `release: "a1b2c3"` | The release of your app (a commit or a version, up to 80 characters), so your agent can compare releases |
| `api_host` | Where `t.js` is served from, if not `https://t.nextanalytica.app` |
