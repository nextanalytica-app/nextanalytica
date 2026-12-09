/**
 * "Platform × feature" pages: one page per framework and feature (events, consent, orders, signed-in people,
 * AI crawlers), with that framework's own code. Every call is one the package exports
 * (packages/tag: `track`, `order`, `consent`, `identify`, `reset` from `@nextanalytica/tag`, which do nothing on the
 * server) or the server events endpoint its README documents; each page links to the general page that explains it.
 */
import { NEWEST, pathOf, type DocPage } from "../content.ts";
import { PLAT } from "../../lib/tag.ts";
import { platformSlug } from "./platforms.ts";

type Feature = "events" | "consent" | "orders" | "identify" | "ai-crawlers";
interface Spec { platform: string; feature: Feature; lead: string; sections: [string, string[]][] }

const SERVER_NOTE = "These functions only run in the browser: on the server they do nothing, so call them from code that runs in the browser.";
const ASK: Record<Feature, string[]> = {
  events: ["Which events happen most this week?", "What's the sign-up rate by channel this month?"],
  consent: ["How many visitors this week came before answering the banner?"],
  orders: ["Revenue by channel this month, against last month.", "Which campaigns brought orders?"],
  identify: ["What did user u_4821 do this week?", "Which plans do the people who came back belong to?"],
  "ai-crawlers": ["Which AI crawlers read the site this week, and which pages?"],
};
const MORE: Record<Feature, [string, string]> = {
  events: ["Custom events", "/docs/tracking/custom-events"],
  consent: ["Cookieless counting and consent", "/docs/tracking/cookieless-and-consent"],
  orders: ["Revenue tracking", "/docs/learn/revenue-tracking"],
  identify: ["Identify people", "/docs/tracking/identify-people"],
  "ai-crawlers": ["AI crawlers", "/docs/tracking/ai-crawlers"],
};
const TITLE: Record<Feature, (n: string) => [string, string, string]> = {
  events: n => [`${n} custom events`, `Track Custom Events in ${n}: Sign-ups and Conversions`, `Send custom events from a ${n} app with @nextanalytica/tag: sign-ups, demo requests and conversions your agent reads by channel.`],
  consent: n => [`${n} cookie consent`, `${n} Cookie Consent and Analytics: Pass the Answer Right`, `Wire a cookie banner in ${n} to analytics: count without cookies until the answer, and pass the saved answer on every page.`],
  orders: n => [`${n} revenue tracking`, `Track Orders and Revenue in ${n}`, `Record orders in a ${n} app, from the browser or from your server, so revenue ties to the visit, channel and campaign it came from.`],
  identify: n => [`${n} user identification`, `Identify Signed-In Users in ${n} Analytics`, `Tell analytics who signed in to your ${n} app, after consent, so one person's visits on every device make one profile.`],
  "ai-crawlers": n => n === "Next.js"
    ? [`${n} AI crawler tracking`, `Track AI Crawlers in ${n} With Middleware`, `See which AI crawlers read your ${n} site: a few lines in middleware.ts pass GPTBot, ClaudeBot and ChatGPT-User hits to nextanalytica.`]
    : [`${n} AI crawler tracking`, `Track AI Crawlers on a ${n} Site`, `See which AI crawlers read your ${n} site: a Cloudflare Worker in front of it passes GPTBot, ClaudeBot and ChatGPT-User hits to nextanalytica.`],
};

const ts = (file: string, code: string) => ["```tsx title=\"" + file + "\"", code, "```"];

const SPECS: Spec[] = [
  // Next.js
  { platform: "nextjs", feature: "events", lead: "In a Next.js app, send custom events with `track` from `@nextanalytica/tag`, in a client component, where the user's action happens. Mark the events that matter as conversions, and your agent reads conversion rates by channel and page.",
    sections: [["Where do you call track?", ["Calls belong in client components: add `\"use client\"` and call `track` in the event handler.", "", ...ts("app/signup/SignupButton.tsx", `"use client";
import { track } from "@nextanalytica/tag";

export function SignupButton() {
  return <button onClick={() => track("signup_started", { plan: "team" })}>Start free</button>;
}`), "", SERVER_NOTE]],
      ["What about actions that finish on the server?", ["A sign-up your server approves, or anything a Server Action confirms, can go from the server as a server event, with a server key in an environment variable:", "", ...ts("app/actions.ts", `"use server";

export async function approveSignup(userId: string) {
  await fetch("https://t.nextanalytica.app/s", {
    method: "POST",
    headers: { Authorization: \`Bearer \${process.env.NEXTANALYTICA_SERVER_KEY}\`, "Content-Type": "application/json" },
    body: JSON.stringify({ events: [{ type: "custom", user_id: userId, name: "signup_approved" }] }),
  });
}`), "", "A server event belongs to no visit, so it counts under the channel \"Server\"."]]] },
  { platform: "nextjs", feature: "consent", lead: "In Next.js, read your consent cookie in the root layout and tell the tag the saved answer on every page: with a yes, the tag line carries `data-consent=\"granted\"`; with a no, leave the tag out. Until the visitor answers, nextanalytica counts without cookies.",
    sections: [["How does it look?", ["The full walkthrough, with the Server Action that saves the answer and the banner component, is on [Next.js cookies and analytics](/docs/tracking/nextjs-cookie-consent). The short version, with the package's component:", "", ...ts("app/layout.tsx", `import { cookies } from "next/headers";
import { Analytics } from "@nextanalytica/tag/next";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const consent = (await cookies()).get("consent")?.value; // "yes", "no" or undefined
  return (
    <html lang="en">
      <body>
        {children}
        {consent !== "no" && <Analytics project="na_…" {...(consent === "yes" ? { consent: "granted" } : {})} />}
      </body>
    </html>
  );
}`), "", "When the visitor clicks your banner, call `consent(true)` or `consent(false)` from `@nextanalytica/tag` in the client component that handles it."]]] },
  { platform: "nextjs", feature: "orders", lead: "In Next.js, record an order with `order({ ref, value, currency })` on the page that confirms it, or from your server when the payment is confirmed there. `ref` makes a repeated call count once, so the confirmation page can reload safely.",
    sections: [["From the confirmation page", ts("app/thanks/Confirmed.tsx", `"use client";
import { useEffect } from "react";
import { order } from "@nextanalytica/tag";

export function Confirmed({ orderRef, total }: { orderRef: string; total: number }) {
  useEffect(() => { order({ ref: orderRef, value: total, currency: "EUR" }); }, [orderRef, total]);
  return <p>Thanks for your order.</p>;
}`)],
      ["From the server", ["When the payment is confirmed in a webhook or a Route Handler, send an `order` event with your own user id:", "", ...ts("app/api/paid/route.ts", `export async function POST(req: Request) {
  const { userId, ref, total } = await req.json();
  await fetch("https://t.nextanalytica.app/s", {
    method: "POST",
    headers: { Authorization: \`Bearer \${process.env.NEXTANALYTICA_SERVER_KEY}\`, "Content-Type": "application/json" },
    body: JSON.stringify({ events: [{ type: "order", user_id: userId, value: total, currency: "EUR", ref }] }),
  });
  return new Response(null, { status: 204 });
}`), "", "Send each order once, from one place: from the page or from the server."]]] },
  { platform: "nextjs", feature: "identify", lead: "In Next.js, call `identify` with your own user id once the person is signed in, and `reset` when they sign out. It works only after consent; before it, the call does nothing.",
    sections: [["Where do you call it?", ["In a client component that knows the signed-in user, such as one rendered by your layout:", "", ...ts("app/IdentifyUser.tsx", `"use client";
import { useEffect } from "react";
import { identify } from "@nextanalytica/tag";

export function IdentifyUser({ id, plan }: { id: string; plan: string }) {
  useEffect(() => { identify(id, { plan }); }, [id, plan]);
  return null;
}`), "", "Use your own user id, never an email. On sign-out, call `reset()` from `@nextanalytica/tag`, so the next person on the same browser starts fresh."]]] },
  { platform: "nextjs", feature: "ai-crawlers", lead: "AI crawlers never run your tag, so in Next.js you count them in middleware: `sendCrawlerHit` from `@nextanalytica/tag/next/crawlers` passes one hit per AI crawler request to nextanalytica after your app has answered, and sends nothing about people.",
    sections: [["How do you add it?", ["Make a server key, store it as `NEXTANALYTICA_SERVER_KEY` on your host, and call the sender in `middleware.ts`, passing the key from your own code:", "", ...ts("middleware.ts", `import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { sendCrawlerHit } from "@nextanalytica/tag/next/crawlers";

export function middleware(req: NextRequest, event: NextFetchEvent) {
  sendCrawlerHit(req, event, { serverKey: process.env.NEXTANALYTICA_SERVER_KEY });
  return NextResponse.next();
}`), "", "If your middleware already does something, add the `sendCrawlerHit` line to it. Test it by fetching a page with `curl -A \"ChatGPT-User/1.0\"`, then ask your agent. Details: [AI crawlers](/docs/tracking/ai-crawlers#how-do-i-set-up-next-js)."]]] },
  // React
  { platform: "react", feature: "events", lead: "In a React app, send custom events with `track` from `@nextanalytica/tag` in the event handler where the action happens. Mark the events that matter as conversions, and your agent reads conversion rates by channel and page.",
    sections: [["How does it look?", ts("src/PricingCta.tsx", `import { track } from "@nextanalytica/tag";

export function PricingCta() {
  return <button onClick={() => track("demo_requested", { source: "pricing" })}>Book a demo</button>;
}`)], ["What else should you know?", ["Calls made before the tag has loaded wait and go in order. Keep property names short and in `snake_case`, and never put an email or a name in them."]]] },
  { platform: "react", feature: "consent", lead: "In React, pass your banner's answer with `consent()` from `@nextanalytica/tag`, both when the visitor clicks and on every app start, from the answer you saved. Until there's an answer, nextanalytica counts without cookies.",
    sections: [["How does it look?", ["The full walkthrough, with a plain banner and with react-cookie-consent, is on [React cookie consent and analytics](/docs/tracking/react-cookie-consent). The core:", "", ...ts("src/App.tsx", `import { Analytics, consent } from "@nextanalytica/tag/react";

const saved = localStorage.getItem("consent"); // "yes", "no" or null
if (saved !== null) consent(saved === "yes");

export function App() {
  return <Analytics project="na_…" />;
}`)]]] },
  { platform: "react", feature: "orders", lead: "In React, record an order with `order({ ref, value, currency })` once the order is confirmed. `ref` makes a repeated call count once.",
    sections: [["How does it look?", ts("src/OrderConfirmed.tsx", `import { useEffect } from "react";
import { order } from "@nextanalytica/tag";

export function OrderConfirmed({ orderRef, total }: { orderRef: string; total: number }) {
  useEffect(() => { order({ ref: orderRef, value: total, currency: "EUR" }); }, [orderRef, total]);
  return <p>Thanks for your order.</p>;
}`)], ["What about payments confirmed later?", ["Send them from your server as `order` events with a server key: see [Revenue tracking](/docs/learn/revenue-tracking#what-about-orders-the-browser-never-sees)."]]] },
  { platform: "react", feature: "identify", lead: "In React, call `identify` with your own user id once the person is signed in, and `reset` on sign-out. It works only after consent.",
    sections: [["How does it look?", ts("src/useIdentify.ts", `import { useEffect } from "react";
import { identify, reset } from "@nextanalytica/tag";

export function useIdentify(user: { id: string; plan: string } | null) {
  useEffect(() => {
    if (user) identify(user.id, { plan: user.plan });
    else reset();
  }, [user?.id, user?.plan]);
}`)]] },
  // Nuxt
  { platform: "nuxt", feature: "events", lead: "In Nuxt, send custom events with `track` from `@nextanalytica/tag` in a component's event handler. The Nuxt module puts the tag in every server-rendered page; `track` runs in the browser.",
    sections: [["How does it look?", ["```vue title=\"components/SignupButton.vue\"\n<script setup lang=\"ts\">\nimport { track } from \"@nextanalytica/tag\";\n</script>\n\n<template>\n  <button @click=\"track('signup_started', { plan: 'team' })\">Start free</button>\n</template>\n```", "", SERVER_NOTE]]] },
  { platform: "nuxt", feature: "consent", lead: "In Nuxt, pass your banner's answer with `consent()` from `@nextanalytica/tag` when the visitor clicks, and on every page load from the answer you saved, in a client-only plugin. Until there's an answer, nextanalytica counts without cookies.",
    sections: [["How does it look?", ["```ts title=\"plugins/consent.client.ts\"\nimport { consent } from \"@nextanalytica/tag\";\n\nexport default defineNuxtPlugin(() => {\n  const saved = localStorage.getItem(\"consent\"); // \"yes\", \"no\" or null\n  if (saved !== null) consent(saved === \"yes\");\n});\n```", "", "Your banner component saves the answer and calls `consent(true)` or `consent(false)` when the visitor clicks."]]] },
  { platform: "nuxt", feature: "orders", lead: "In Nuxt, record an order with `order({ ref, value, currency })` in the component the confirmation page renders. `ref` makes a repeated call count once.",
    sections: [["How does it look?", ["```vue title=\"components/OrderConfirmed.vue\"\n<script setup lang=\"ts\">\nimport { onMounted } from \"vue\";\nimport { order } from \"@nextanalytica/tag\";\n\nconst props = defineProps<{ orderRef: string; total: number }>();\nonMounted(() => order({ ref: props.orderRef, value: props.total, currency: \"EUR\" }));\n</script>\n```"]], ["What about payments confirmed later?", ["Send them from a server route as `order` events with a server key: see [Revenue tracking](/docs/learn/revenue-tracking#what-about-orders-the-browser-never-sees)."]]] },
  { platform: "nuxt", feature: "identify", lead: "In Nuxt, call `identify` with your own user id once the person is signed in, and `reset` on sign-out, from code that runs in the browser. It works only after consent.",
    sections: [["How does it look?", ["```ts title=\"composables/useIdentify.ts\"\nimport { identify, reset } from \"@nextanalytica/tag\";\n\nexport function useIdentify(user: { id: string; plan: string } | null) {\n  if (import.meta.server) return;\n  if (user) identify(user.id, { plan: user.plan });\n  else reset();\n}\n```"]]] },
  // SvelteKit
  { platform: "svelte", feature: "events", lead: "In SvelteKit, send custom events with `track` from `@nextanalytica/tag` in a component's event handler. Mark the events that matter as conversions, and your agent reads conversion rates by channel and page.",
    sections: [["How does it look?", ["```svelte title=\"src/lib/SignupButton.svelte\"\n<script>\n  import { track } from '@nextanalytica/tag'\n</script>\n\n<button on:click={() => track('signup_started', { plan: 'team' })}>Start free</button>\n```", "", SERVER_NOTE]]] },
  { platform: "svelte", feature: "consent", lead: "In SvelteKit, pass your banner's answer with `consent()` from `@nextanalytica/tag` when the visitor clicks, and on every app start from the answer you saved, in the root layout once it's mounted in the browser. Until there's an answer, nextanalytica counts without cookies.",
    sections: [["How does it look?", ["```svelte title=\"src/routes/+layout.svelte\"\n<script>\n  import { onMount } from 'svelte'\n  import { inject } from '@nextanalytica/tag/sveltekit'\n  import { consent } from '@nextanalytica/tag'\n\n  inject({ project: 'na_…' })\n  onMount(() => {\n    const saved = localStorage.getItem('consent') // 'yes', 'no' or null\n    if (saved !== null) consent(saved === 'yes')\n  })\n</script>\n\n<slot />\n```", "", "Your banner saves the answer and calls `consent(true)` or `consent(false)` when the visitor clicks."]]] },
  { platform: "svelte", feature: "orders", lead: "In SvelteKit, record an order with `order({ ref, value, currency })` in the component the confirmation page renders. `ref` makes a repeated call count once.",
    sections: [["How does it look?", ["```svelte title=\"src/lib/OrderConfirmed.svelte\"\n<script>\n  import { onMount } from 'svelte'\n  import { order } from '@nextanalytica/tag'\n\n  export let orderRef\n  export let total\n  onMount(() => order({ ref: orderRef, value: total, currency: 'EUR' }))\n</script>\n\n<p>Thanks for your order.</p>\n```"]], ["What about payments confirmed later?", ["Send them from a server endpoint as `order` events with a server key: see [Revenue tracking](/docs/learn/revenue-tracking#what-about-orders-the-browser-never-sees)."]]] },
  // Astro
  { platform: "astro", feature: "events", lead: "In Astro, send custom events with `track` from `@nextanalytica/tag` in a `<script>` in your component, which Astro bundles and runs in the browser. Mark the events that matter as conversions.",
    sections: [["How does it look?", ["```astro title=\"src/components/SignupButton.astro\"\n<button id=\"signup\">Start free</button>\n\n<script>\n  import { track } from '@nextanalytica/tag'\n\n  document.getElementById('signup')?.addEventListener('click', () => {\n    track('signup_started', { plan: 'team' })\n  })\n</script>\n```", "", "The tag itself comes from the `<Analytics />` component in your layout's `<head>`; see [Astro analytics](/docs/platforms/astro)."]]] },
  { platform: "astro", feature: "consent", lead: "In Astro, pass your banner's answer with `consent()` from `@nextanalytica/tag` when the visitor clicks, and on every page from the answer you saved, in a script in your layout. Until there's an answer, nextanalytica counts without cookies.",
    sections: [["How does it look?", ["```astro title=\"src/layouts/Layout.astro\"\n---\nimport Analytics from '@nextanalytica/tag/astro'\n---\n<html>\n  <head><Analytics project=\"na_…\" /></head>\n  <body>\n    <slot />\n    <script>\n      import { consent } from '@nextanalytica/tag'\n\n      const saved = localStorage.getItem('consent') // 'yes', 'no' or null\n      if (saved !== null) consent(saved === 'yes')\n    </script>\n  </body>\n</html>\n```", "", "Your banner saves the answer and calls `consent(true)` or `consent(false)` when the visitor clicks."]]] },
  { platform: "astro", feature: "orders", lead: "In Astro, record an order with `order({ ref, value, currency })` in a script on the confirmation page. `ref` makes a repeated call count once.",
    sections: [["How does it look?", ["```astro title=\"src/pages/thanks.astro\"\n---\nconst orderRef = Astro.url.searchParams.get('order') ?? ''\nconst total = Number(Astro.url.searchParams.get('total') ?? 0)\n---\n<p id=\"thanks\" data-ref={orderRef} data-total={total}>Thanks for your order.</p>\n\n<script>\n  import { order } from '@nextanalytica/tag'\n\n  const el = document.getElementById('thanks')\n  if (el) order({ ref: el.dataset.ref ?? '', value: Number(el.dataset.total), currency: 'EUR' })\n</script>\n```", "", "The page passes the order to its script through `data-` attributes, and `order` from the package waits for the tag if it hasn't loaded yet. Reading the order from the query string needs the page to render on request."]], ["What about payments confirmed later?", ["Send them from an API endpoint as `order` events with a server key: see [Revenue tracking](/docs/learn/revenue-tracking#what-about-orders-the-browser-never-sees)."]]] },
  // Vue
  { platform: "vue", feature: "events", lead: "In a Vue app, send custom events with `track` from `@nextanalytica/tag` in a component's event handler. Mark the events that matter as conversions, and your agent reads conversion rates by channel and page.",
    sections: [["How does it look?", ["```vue title=\"src/components/SignupButton.vue\"\n<script setup lang=\"ts\">\nimport { track } from \"@nextanalytica/tag\";\n</script>\n\n<template>\n  <button @click=\"track('signup_started', { plan: 'team' })\">Start free</button>\n</template>\n```", "", "Calls made before the tag has loaded wait and go in order."]]] },
  { platform: "vue", feature: "consent", lead: "In Vue, pass your banner's answer with `consent()` from `@nextanalytica/tag` when the visitor clicks, and at every app start from the answer you saved. Until there's an answer, nextanalytica counts without cookies.",
    sections: [["How does it look?", ["```ts title=\"src/main.ts\"\nimport { createApp } from \"vue\";\nimport { nextanalytica } from \"@nextanalytica/tag/vue\";\nimport { consent } from \"@nextanalytica/tag\";\nimport App from \"./App.vue\";\n\nconst saved = localStorage.getItem(\"consent\"); // \"yes\", \"no\" or null\nif (saved !== null) consent(saved === \"yes\");\n\ncreateApp(App).use(nextanalytica, { project: \"na_…\" }).mount(\"#app\");\n```", "", "Your banner component saves the answer and calls `consent(true)` or `consent(false)` when the visitor clicks."]]] },
  { platform: "vue", feature: "orders", lead: "In Vue, record an order with `order({ ref, value, currency })` once the order is confirmed. `ref` makes a repeated call count once.",
    sections: [["How does it look?", ["```vue title=\"src/components/OrderConfirmed.vue\"\n<script setup lang=\"ts\">\nimport { onMounted } from \"vue\";\nimport { order } from \"@nextanalytica/tag\";\n\nconst props = defineProps<{ orderRef: string; total: number }>();\nonMounted(() => order({ ref: props.orderRef, value: props.total, currency: \"EUR\" }));\n</script>\n\n<template>\n  <p>Thanks for your order.</p>\n</template>\n```"]], ["What about payments confirmed later?", ["Send them from your server as `order` events with a server key: see [Revenue tracking](/docs/learn/revenue-tracking#what-about-orders-the-browser-never-sees)."]]] },
  // Remix
  { platform: "remix", feature: "events", lead: "In Remix, send custom events with `track` from `@nextanalytica/tag` in a component's event handler, and send what your actions confirm on the server as server events.",
    sections: [["In a component", ts("app/components/SignupButton.tsx", `import { track } from "@nextanalytica/tag";

export function SignupButton() {
  return <button onClick={() => track("signup_started", { plan: "team" })}>Start free</button>;
}`)],
      ["In an action", ["What only the server knows, such as an approved sign-up, goes as a server event with a server key in an environment variable:", "", ...ts("app/routes/signup.tsx", `import type { ActionFunctionArgs } from "@remix-run/node";

export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  const userId = String(form.get("userId"));
  await fetch("https://t.nextanalytica.app/s", {
    method: "POST",
    headers: { Authorization: \`Bearer \${process.env.NEXTANALYTICA_SERVER_KEY}\`, "Content-Type": "application/json" },
    body: JSON.stringify({ events: [{ type: "custom", user_id: userId, name: "signup_approved" }] }),
  });
  return null;
}`), "", "A server event belongs to no visit, so it counts under the channel \"Server\"."]]] },
  { platform: "remix", feature: "consent", lead: "In Remix, pass your banner's answer with `consent()` from `@nextanalytica/tag` when the visitor clicks, and on every app start from the answer you saved, in an effect in `app/root.tsx`. Until there's an answer, nextanalytica counts without cookies.",
    sections: [["How does it look?", ts("app/root.tsx", `import { useEffect } from "react";
import { Links, Meta, Outlet, Scripts, ScrollRestoration } from "@remix-run/react";
import { Analytics } from "@nextanalytica/tag/react";
import { consent } from "@nextanalytica/tag";

export default function App() {
  useEffect(() => {
    const saved = localStorage.getItem("consent"); // "yes", "no" or null
    if (saved !== null) consent(saved === "yes");
  }, []);
  return (
    <html lang="en">
      <head><Meta /><Links /></head>
      <body>
        <Outlet />
        <ScrollRestoration />
        <Scripts />
        <Analytics project="na_…" />
      </body>
    </html>
  );
}`)]] },
  { platform: "remix", feature: "orders", lead: "In Remix, record an order with `order({ ref, value, currency })` on the confirmation route, or from an action when the payment is confirmed on the server. `ref` makes a repeated call count once.",
    sections: [["On the confirmation route", ts("app/routes/thanks.tsx", `import { useEffect } from "react";
import { useLoaderData } from "@remix-run/react";
import { order } from "@nextanalytica/tag";

export default function Thanks() {
  const { orderRef, total } = useLoaderData<{ orderRef: string; total: number }>();
  useEffect(() => { order({ ref: orderRef, value: total, currency: "EUR" }); }, [orderRef, total]);
  return <p>Thanks for your order.</p>;
}`)], ["From the server", ["Send payments confirmed later as `order` events from an action or a resource route, with a server key: see [Revenue tracking](/docs/learn/revenue-tracking#what-about-orders-the-browser-never-sees)."]]] },
  // Angular
  { platform: "angular", feature: "events", lead: "In Angular, send custom events with `track` from `@nextanalytica/tag` in a component method bound to the user's action. Mark the events that matter as conversions, and your agent reads conversion rates by channel and page.",
    sections: [["How does it look?", ts("src/app/signup-button.component.ts", `import { Component } from "@angular/core";
import { track } from "@nextanalytica/tag";

@Component({
  selector: "app-signup-button",
  standalone: true,
  template: \`<button (click)="start()">Start free</button>\`,
})
export class SignupButtonComponent {
  start() {
    track("signup_started", { plan: "team" });
  }
}`)], ["What about server-side rendering?", [SERVER_NOTE]]] },
  { platform: "angular", feature: "consent", lead: "In Angular, pass your banner's answer with `consent()` from `@nextanalytica/tag` when the visitor clicks, and at every app start from the answer you saved, in `main.ts` before the app bootstraps. Until there's an answer, nextanalytica counts without cookies.",
    sections: [["How does it look?", ts("src/main.ts", `import { bootstrapApplication } from "@angular/platform-browser";
import nextanalytica, { consent } from "@nextanalytica/tag";
import { AppComponent } from "./app/app.component";

nextanalytica.init("na_…");
const saved = localStorage.getItem("consent"); // "yes", "no" or null
if (saved !== null) consent(saved === "yes");

bootstrapApplication(AppComponent);`)]] },
  { platform: "angular", feature: "orders", lead: "In Angular, record an order with `order({ ref, value, currency })` when the confirmation component loads. `ref` makes a repeated call count once.",
    sections: [["How does it look?", ts("src/app/order-confirmed.component.ts", `import { Component, Input, OnInit } from "@angular/core";
import { order } from "@nextanalytica/tag";

@Component({ selector: "app-order-confirmed", standalone: true, template: \`<p>Thanks for your order.</p>\` })
export class OrderConfirmedComponent implements OnInit {
  @Input({ required: true }) orderRef!: string;
  @Input({ required: true }) total!: number;
  ngOnInit() {
    order({ ref: this.orderRef, value: this.total, currency: "EUR" });
  }
}`)], ["What about payments confirmed later?", ["Send them from your server as `order` events with a server key: see [Revenue tracking](/docs/learn/revenue-tracking#what-about-orders-the-browser-never-sees)."]]] },
  { platform: "angular", feature: "identify", lead: "In Angular, call `identify` with your own user id once the person is signed in, and `reset` on sign-out, typically from your auth service. It works only after consent.",
    sections: [["How does it look?", ts("src/app/auth.service.ts", `import { Injectable } from "@angular/core";
import { identify, reset } from "@nextanalytica/tag";

@Injectable({ providedIn: "root" })
export class AuthService {
  signedIn(user: { id: string; plan: string }) {
    identify(user.id, { plan: user.plan });
  }
  signedOut() {
    reset();
  }
}`)]] },
  // Gatsby
  { platform: "gatsby", feature: "events", lead: "In Gatsby, send custom events with `track` from `@nextanalytica/tag` in a component's event handler. The Gatsby plugin adds the tag and counts page changes; `track` adds your own events.",
    sections: [["How does it look?", ts("src/components/SignupButton.tsx", `import * as React from "react";
import { track } from "@nextanalytica/tag";

export function SignupButton() {
  return <button onClick={() => track("signup_started", { plan: "team" })}>Start free</button>;
}`), ]] },
  { platform: "gatsby", feature: "consent", lead: "In Gatsby, pass the saved answer with `consent()` from `@nextanalytica/tag` when the site starts in the browser, in `gatsby-browser`, and again when the visitor clicks your banner. Until there's an answer, nextanalytica counts without cookies.",
    sections: [["How does it look?", ts("gatsby-browser.tsx", `import { consent } from "@nextanalytica/tag";

export const onClientEntry = () => {
  const saved = localStorage.getItem("consent"); // "yes", "no" or null
  if (saved !== null) consent(saved === "yes");
};`)]] },
  { platform: "gatsby", feature: "orders", lead: "In Gatsby, record an order with `order({ ref, value, currency })` when the confirmation component mounts. `ref` makes a repeated call count once.",
    sections: [["How does it look?", ts("src/components/OrderConfirmed.tsx", `import * as React from "react";
import { order } from "@nextanalytica/tag";

export function OrderConfirmed({ orderRef, total }: { orderRef: string; total: number }) {
  React.useEffect(() => { order({ ref: orderRef, value: total, currency: "EUR" }); }, [orderRef, total]);
  return <p>Thanks for your order.</p>;
}`)]] },
  { platform: "gatsby", feature: "identify", lead: "In Gatsby, call `identify` with your own user id once the person is signed in, and `reset` on sign-out. It works only after consent.",
    sections: [["How does it look?", ts("src/hooks/useIdentify.ts", `import * as React from "react";
import { identify, reset } from "@nextanalytica/tag";

export function useIdentify(user: { id: string; plan: string } | null) {
  React.useEffect(() => {
    if (user) identify(user.id, { plan: user.plan });
    else reset();
  }, [user?.id, user?.plan]);
}`)]] },
  // React Router
  { platform: "react-router", feature: "events", lead: "In React Router, send custom events with `track` from `@nextanalytica/tag` in a component, and what your actions confirm on the server as server events.",
    sections: [["In a component", ts("app/components/SignupButton.tsx", `import { track } from "@nextanalytica/tag";

export function SignupButton() {
  return <button onClick={() => track("signup_started", { plan: "team" })}>Start free</button>;
}`)], ["In an action", ["What only the server knows goes as a server event with a server key in an environment variable:", "", ...ts("app/routes/signup.tsx", `export async function action({ request }: { request: Request }) {
  const form = await request.formData();
  await fetch("https://t.nextanalytica.app/s", {
    method: "POST",
    headers: { Authorization: \`Bearer \${process.env.NEXTANALYTICA_SERVER_KEY}\`, "Content-Type": "application/json" },
    body: JSON.stringify({ events: [{ type: "custom", user_id: String(form.get("userId")), name: "signup_approved" }] }),
  });
  return null;
}`), "", "A server event belongs to no visit, so it counts under the channel \"Server\"."]]] },
  { platform: "react-router", feature: "consent", lead: "In React Router, pass the saved answer with `consent()` from `@nextanalytica/tag` in an effect in `app/root.tsx`, and again when the visitor clicks your banner. Until there's an answer, nextanalytica counts without cookies.",
    sections: [["How does it look?", ts("app/root.tsx", `import { useEffect } from "react";
import { Analytics } from "@nextanalytica/tag/react";
import { consent } from "@nextanalytica/tag";

export function ConsentFromStorage() {
  useEffect(() => {
    const saved = localStorage.getItem("consent"); // "yes", "no" or null
    if (saved !== null) consent(saved === "yes");
  }, []);
  return <Analytics project="na_…" />;
}
// render <ConsentFromStorage /> inside <body>, next to <Scripts />`)]] },
  { platform: "react-router", feature: "orders", lead: "In React Router, record an order with `order({ ref, value, currency })` on the confirmation route, with the order from its loader. `ref` makes a repeated call count once.",
    sections: [["How does it look?", ts("app/routes/thanks.tsx", `import { useEffect } from "react";
import { useLoaderData } from "react-router";
import { order } from "@nextanalytica/tag";

export default function Thanks() {
  const { orderRef, total } = useLoaderData() as { orderRef: string; total: number };
  useEffect(() => { order({ ref: orderRef, value: total, currency: "EUR" }); }, [orderRef, total]);
  return <p>Thanks for your order.</p>;
}`)]] },
  { platform: "react-router", feature: "identify", lead: "In React Router, call `identify` with your own user id once the person is signed in, and `reset` on sign-out. It works only after consent.",
    sections: [["How does it look?", ts("app/hooks/useIdentify.ts", `import { useEffect } from "react";
import { identify, reset } from "@nextanalytica/tag";

export function useIdentify(user: { id: string; plan: string } | null) {
  useEffect(() => {
    if (user) identify(user.id, { plan: user.plan });
    else reset();
  }, [user?.id, user?.plan]);
}`)]] },
  // TanStack Start
  { platform: "tanstack", feature: "events", lead: "In TanStack Start, send custom events with `track` from `@nextanalytica/tag` in a component's event handler. Mark the events that matter as conversions.",
    sections: [["How does it look?", ts("src/components/SignupButton.tsx", `import { track } from "@nextanalytica/tag";

export function SignupButton() {
  return <button onClick={() => track("signup_started", { plan: "team" })}>Start free</button>;
}`), ], ["What about server functions?", [SERVER_NOTE + " For what your server confirms, send a server event with a server key: see [Revenue tracking](/docs/learn/revenue-tracking#what-about-orders-the-browser-never-sees)."]]] },
  { platform: "tanstack", feature: "consent", lead: "In TanStack Start, start the tag once in the browser and pass the saved answer with `consent()` from `@nextanalytica/tag`, in an effect in your root route. Until there's an answer, nextanalytica counts without cookies.",
    sections: [["How does it look?", ts("src/routes/__root.tsx", `import { useEffect } from "react";
import nextanalytica, { consent } from "@nextanalytica/tag";

// inside your root route's component:
useEffect(() => {
  nextanalytica.init("na_…");
  const saved = localStorage.getItem("consent"); // "yes", "no" or null
  if (saved !== null) consent(saved === "yes");
}, []);`)]] },
  { platform: "tanstack", feature: "orders", lead: "In TanStack Start, record an order with `order({ ref, value, currency })` when the confirmation component mounts. `ref` makes a repeated call count once.",
    sections: [["How does it look?", ts("src/components/OrderConfirmed.tsx", `import { useEffect } from "react";
import { order } from "@nextanalytica/tag";

export function OrderConfirmed({ orderRef, total }: { orderRef: string; total: number }) {
  useEffect(() => { order({ ref: orderRef, value: total, currency: "EUR" }); }, [orderRef, total]);
  return <p>Thanks for your order.</p>;
}`)]] },
  { platform: "tanstack", feature: "identify", lead: "In TanStack Start, call `identify` with your own user id once the person is signed in, and `reset` on sign-out. It works only after consent.",
    sections: [["How does it look?", ts("src/hooks/useIdentify.ts", `import { useEffect } from "react";
import { identify, reset } from "@nextanalytica/tag";

export function useIdentify(user: { id: string; plan: string } | null) {
  useEffect(() => {
    if (user) identify(user.id, { plan: user.plan });
    else reset();
  }, [user?.id, user?.plan]);
}`)]] },
  // identify for SvelteKit, Astro, Vue, Remix
  { platform: "svelte", feature: "identify", lead: "In SvelteKit, call `identify` with your own user id once the person is signed in, and `reset` on sign-out, in the browser. It works only after consent.",
    sections: [["How does it look?", ["```svelte title=\"src/routes/+layout.svelte\"\n<script>\n  import { onMount } from 'svelte'\n  import { identify } from '@nextanalytica/tag'\n\n  export let data // { user } from your +layout.server.ts\n  onMount(() => { if (data.user) identify(data.user.id, { plan: data.user.plan }) })\n</script>\n\n<slot />\n```", "", "On sign-out, call `reset()` from `@nextanalytica/tag`."]]] },
  { platform: "astro", feature: "identify", lead: "In Astro, call `identify` with your own user id once the person is signed in, in a script on a page that knows the user. It works only after consent.",
    sections: [["How does it look?", ["```astro title=\"src/pages/account.astro\"\n---\nconst user = Astro.locals.user // however your app keeps the signed-in user\n---\n<div id=\"me\" data-id={user?.id} data-plan={user?.plan}></div>\n\n<script>\n  import { identify } from '@nextanalytica/tag'\n\n  const el = document.getElementById('me')\n  if (el?.dataset.id) identify(el.dataset.id, { plan: el.dataset.plan ?? '' })\n</script>\n```", "", "On sign-out, call `reset()` from `@nextanalytica/tag`."]]] },
  { platform: "vue", feature: "identify", lead: "In Vue, call `identify` with your own user id once the person is signed in, and `reset` on sign-out. It works only after consent.",
    sections: [["How does it look?", ["```ts title=\"src/composables/useIdentify.ts\"\nimport { watch, type Ref } from \"vue\";\nimport { identify, reset } from \"@nextanalytica/tag\";\n\nexport function useIdentify(user: Ref<{ id: string; plan: string } | null>) {\n  watch(user, u => (u ? identify(u.id, { plan: u.plan }) : reset()), { immediate: true });\n}\n```"]]] },
  { platform: "remix", feature: "identify", lead: "In Remix, call `identify` with your own user id once the person is signed in, from the user your root loader returns, and `reset` on sign-out. It works only after consent.",
    sections: [["How does it look?", ts("app/hooks/useIdentify.ts", `import { useEffect } from "react";
import { identify, reset } from "@nextanalytica/tag";

export function useIdentify(user: { id: string; plan: string } | null) {
  useEffect(() => {
    if (user) identify(user.id, { plan: user.plan });
    else reset();
  }, [user?.id, user?.plan]);
}`)]] },
  // Site builders: the tag's window API
  { platform: "framer", feature: "events", lead: "In Framer, send custom events from a script in your project's custom code: Project Settings, the Custom Code tab, then Add Script. A script that sets up listeners runs once; Framer suggests running scripts that track page events on every page visit.",
    sections: [["How does it look?", ["Add a script, choose where it goes and which pages, and set it to run once:", "", "```html", "<script>\n  document.addEventListener(\"click\", e => {\n    if (e.target.closest(\"[data-track='signup']\")) window.nextanalytica?.track(\"signup_started\");\n  });\n</script>", "```", "", "Mark the elements you want to count in Framer with a custom attribute such as `data-track=\"signup\"`, or listen for whatever identifies them on your page."]]] },
  { platform: "framer", feature: "consent", lead: "In Framer, pass your banner's answer to the tag on every page: add a script in Project Settings, the Custom Code tab, set to run on every page visit. Until there's an answer, nextanalytica counts without cookies.",
    sections: [["How does it look?", ["```html", "<script>\n  const saved = localStorage.getItem(\"consent\"); // \"yes\", \"no\" or null\n  if (saved !== null) window.nextanalytica?.consent(saved === \"yes\");\n</script>", "```", "", "Your banner saves the answer and calls `window.nextanalytica.consent(true)` or `consent(false)` when the visitor clicks."]]] },
  { platform: "bubble", feature: "events", lead: "In Bubble, the simplest way to count an action is on the page that follows it: put an HTML element with a script on the thank-you or welcome page. Bubble runs script tags in an HTML element in run mode, not in the editor.",
    sections: [["How does it look?", ["Add an HTML element to the page shown after the sign-up, with:", "", "```html", "<script>\n  window.nextanalytica?.track(\"signup_completed\");\n</script>", "```", "", "The tag itself goes in Settings, SEO / metatags, Script/meta tags in header. See [Bubble analytics](/docs/platforms/bubble)."]]] },
  { platform: "bubble", feature: "consent", lead: "In Bubble, pass your banner's answer to the tag on every page with a script in Settings, SEO / metatags, Script in the body. Until there's an answer, nextanalytica counts without cookies.",
    sections: [["How does it look?", ["```html", "<script>\n  const saved = localStorage.getItem(\"consent\"); // \"yes\", \"no\" or null\n  if (saved !== null) window.nextanalytica?.consent(saved === \"yes\");\n</script>", "```", "", "Your banner saves the answer the same way and calls `window.nextanalytica.consent(true)` or `consent(false)` when the visitor clicks."]]] },
  { platform: "docusaurus", feature: "events", lead: "In Docusaurus, scripts in the config run only on the first page load, so code that should run on every page goes in a client module: its `onRouteDidUpdate` runs once the new page has mounted.",
    sections: [["How does it look?", ["```js title=\"src/analytics.js\"", "export function onRouteDidUpdate({ location, previousLocation }) {\n  if (previousLocation && location.pathname !== previousLocation.pathname && location.pathname.startsWith(\"/docs/\")) {\n    window.nextanalytica?.track(\"docs_page_read\", { section: location.pathname.split(\"/\")[2] ?? \"\" });\n  }\n}", "```", "", "Register it in `docusaurus.config.js` with `clientModules: [require.resolve(\"./src/analytics.js\")]`. The tag counts page views itself; this adds your own event."]]] },
  { platform: "docusaurus", feature: "consent", lead: "In Docusaurus, pass your banner's answer to the tag from a client module, which runs in the browser on every page. Until there's an answer, nextanalytica counts without cookies.",
    sections: [["How does it look?", ["```js title=\"src/consent.js\"", "export function onRouteDidUpdate({ previousLocation }) {\n  if (previousLocation) return; // first page only\n  const saved = localStorage.getItem(\"consent\"); // \"yes\", \"no\" or null\n  if (saved !== null) window.nextanalytica?.consent(saved === \"yes\");\n}", "```", "", "Register it with `clientModules` in `docusaurus.config.js`."]]] },
  { platform: "gtm", feature: "events", lead: "With Google Tag Manager, you may not need new code: the tag reads the events your site already pushes to the dataLayer, such as `sign_up` or `generate_lead`, as custom events. For anything else, a Custom HTML tag can call the tag directly.",
    sections: [["From the dataLayer", ["An event you already push arrives as a custom event of the same name, with its value and currency:", "", "```js", "dataLayer.push({ event: \"generate_lead\", value: 50, currency: \"EUR\" });", "```", "", "See [Events from Google's dataLayer](/docs/tracking/datalayer)."]], ["From a Custom HTML tag", ["In Tags, New, Custom HTML, with a trigger such as a Custom Event:", "", "```html", "<script>\n  window.nextanalytica?.track(\"demo_requested\");\n</script>", "```"]]] },
  { platform: "gtm", feature: "consent", lead: "With Google Tag Manager, pass your banner's answer to the tag from a Custom HTML tag that fires when your banner reports the answer, for example on the Custom Event it pushes. Until there's an answer, nextanalytica counts without cookies.",
    sections: [["How does it look?", ["A Custom HTML tag, triggered by your banner's Custom Event (such as `consent_update`), with:", "", "```html", "<script>\n  window.nextanalytica?.consent({{Analytics consent}} === \"granted\");\n</script>", "```", "", "`{{Analytics consent}}` is a variable you read from your banner's push. Pass the saved answer on every page too, not only when the visitor clicks."]]] },
  { platform: "gtm", feature: "orders", lead: "With Google Tag Manager, orders you already push to the dataLayer as `purchase` arrive in nextanalytica as orders, with their `transaction_id`, value and currency. No new tag needed.",
    sections: [["How does it look?", ["```js", "dataLayer.push({ event: \"purchase\", ecommerce: { transaction_id: \"A-10492\", value: 129.9, currency: \"EUR\" } });", "```", "", "The `transaction_id` makes a repeated push count once. See [Events from Google's dataLayer](/docs/tracking/datalayer)."]]] },
  { platform: "shopify", feature: "events", lead: "In Shopify, send custom events from a script in your theme, where the tag line already is (`theme.liquid`). Shopify's custom pixels run in a sandbox that can't reach your storefront's page, so the tag doesn't work there.",
    sections: [["How does it look?", ["In your theme's code, near the element you want to count:", "", "```html", "<script>\n  document.addEventListener(\"submit\", e => {\n    if (e.target.matches(\"form[action='/contact']\")) window.nextanalytica?.track(\"contact_sent\");\n  });\n</script>", "```", "", "Orders from Shopify's checkout aren't counted by the tag: connect [the Shopify source](/docs/sources/shopify) for paid orders by channel. See [Shopify analytics](/docs/platforms/shopify)."]]] },
  { platform: "shopify", feature: "consent", lead: "In Shopify, pass your banner's answer to the tag from a script in your theme, on every page. Until there's an answer, nextanalytica counts without cookies.",
    sections: [["How does it look?", ["```html", "<script>\n  const saved = localStorage.getItem(\"consent\"); // \"yes\", \"no\" or null\n  if (saved !== null) window.nextanalytica?.consent(saved === \"yes\");\n</script>", "```", "", "Your banner saves the answer and calls `window.nextanalytica.consent(true)` or `consent(false)` when the visitor clicks."]]] },
  { platform: "webflow", feature: "events", lead: "In Webflow, send custom events from a script in your site's custom code, where the tag line already is. The script listens for the action you want to count.",
    sections: [["How does it look?", ["```html", "<script>\n  document.addEventListener(\"click\", e => {\n    if (e.target.closest(\"[data-track='demo']\")) window.nextanalytica?.track(\"demo_requested\");\n  });\n</script>", "```", "", "Give the buttons you want to count a custom attribute such as `data-track=\"demo\"` in Webflow's element settings."]]] },
  { platform: "webflow", feature: "consent", lead: "In Webflow, pass your banner's answer to the tag on every page, from a script in your site's custom code. Until there's an answer, nextanalytica counts without cookies.",
    sections: [["How does it look?", ["```html", "<script>\n  const saved = localStorage.getItem(\"consent\"); // \"yes\", \"no\" or null\n  if (saved !== null) window.nextanalytica?.consent(saved === \"yes\");\n</script>", "```", "", "Your banner saves the answer and calls `window.nextanalytica.consent(true)` or `consent(false)` when the visitor clicks."]]] },
  { platform: "webflow", feature: "ai-crawlers", lead: "To see AI crawlers on a Webflow site, put Cloudflare in front of your custom domain with Webflow's orange-to-orange (O2O) setup, then run nextanalytica's Cloudflare Worker for that domain: it passes AI crawler hits after your site has answered.",
    sections: [["How do you set it up?", ["1. Follow Webflow's guide to O2O to put your domain on Cloudflare.", "2. Follow the Cloudflare Worker steps on [AI crawlers](/docs/tracking/ai-crawlers#does-this-work-with-webflow) for the same domain.", "", "We haven't tested this setup ourselves; the AI crawlers page says the same."]]] },
];

export const featureSlug = (s: { platform: string; feature: Feature }) => `${platformSlug(s.platform)}/${s.feature}`;
export const featureSpecs = () => SPECS.map(s => ({ platform: s.platform, feature: s.feature, name: TITLE[s.feature](PLAT[s.platform]!.nm)[0] }));

export function featurePage(s: Spec): DocPage {
  const name = PLAT[s.platform]!.nm;
  const [title, seo, description] = TITLE[s.feature](name);
  const slug = featureSlug(s);
  const body = [
    s.lead,
    "",
    ...s.sections.flatMap(([h, lines]) => [`## ${h}`, "", ...lines, ""]),
    "## What can you ask your agent?",
    "",
    ...ASK[s.feature].map(q => `- "${q}"`),
    "",
    "## Next steps",
    "",
    `- [${name} analytics](/docs/${platformSlug(s.platform)})`,
    `- [${MORE[s.feature][0]}](${MORE[s.feature][1]})`,
  ].join("\n");
  return { slug, path: pathOf(slug), md: `${pathOf(slug)}.md`, title, description: description.length < 160 ? description : description.slice(0, 157) + "…", body, seoTitle: seo.length <= 60 ? seo : `${name} ${s.feature.replace("-", " ")} | nextanalytica`, updated: NEWEST };
}

export const featurePages = (): DocPage[] => SPECS.map(featurePage);
