/**
 * The sites with a public AI visibility report (/tools/ai-visibility-check/<domain>): well-known tools that the people
 * who read these docs use or compare. What each report says comes from scripts/ai-reports.mts (ai-reports.json),
 * never typed by hand. wix.com is left out: from our server it answered automated requests with a lighter page
 * carrying noindex (or a 403), which says more about its bot defenses than about what search crawlers get.
 */
export interface ReportSite { domain: string; name: string; group: string }

const g = (group: string, list: [domain: string, name: string][]): ReportSite[] => list.map(([domain, name]) => ({ domain, name, group }));

export const REPORT_SITES: ReportSite[] = [
  ...g("Web and product analytics", [
    ["posthog.com", "PostHog"], ["plausible.io", "Plausible"], ["usefathom.com", "Fathom"], ["simpleanalytics.com", "Simple Analytics"],
    ["umami.is", "Umami"], ["matomo.org", "Matomo"], ["mixpanel.com", "Mixpanel"], ["amplitude.com", "Amplitude"],
    ["heap.io", "Heap"], ["hotjar.com", "Hotjar"], ["segment.com", "Segment"], ["datafa.st", "DataFast"],
  ]),
  ...g("Hosting and backends", [
    ["vercel.com", "Vercel"], ["netlify.com", "Netlify"], ["cloudflare.com", "Cloudflare"], ["supabase.com", "Supabase"],
    ["render.com", "Render"], ["fly.io", "Fly.io"], ["railway.com", "Railway"], ["neon.com", "Neon"],
  ]),
  ...g("Developer tools", [
    ["github.com", "GitHub"], ["gitlab.com", "GitLab"], ["sentry.io", "Sentry"], ["linear.app", "Linear"],
    ["resend.com", "Resend"], ["clerk.com", "Clerk"], ["stripe.com", "Stripe"], ["cursor.com", "Cursor"],
  ]),
  ...g("Site builders and stores", [
    ["webflow.com", "Webflow"], ["framer.com", "Framer"], ["shopify.com", "Shopify"], ["wordpress.org", "WordPress"],
    ["ghost.org", "Ghost"], ["squarespace.com", "Squarespace"],
  ]),
  ...g("AI companies", [
    ["openai.com", "OpenAI"], ["anthropic.com", "Anthropic"], ["perplexity.ai", "Perplexity"], ["mistral.ai", "Mistral AI"],
  ]),
];
