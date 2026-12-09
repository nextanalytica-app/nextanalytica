/**
 * Help for a source the person hasn't set up yet: no account, or nothing in it for the project's site (no Search
 * Console property, no GA4 stream, no ad account, payments not tied to visits). A source's page in Sources offers a
 * message to copy into their agent, which sets it up with them.
 *
 * How every message works: the person does what only they can (signing in, billing, identity, clicking Verify), the
 * agent does the rest (DNS, the site's code) and asks before changing anything; the last step brings them back to
 * Sources to connect. Plain English, "your agent", like the idea cards (IDEAS.md).
 */
import { sourceByKind } from "./sources.ts";

export interface SourceSetup {
  /** The row's title on the source's page: what is missing, for this site. */
  line: string;
  /** The message for the person's agent. */
  prompt: string;
}

type Write = (d: string) => { line: string; steps: string[]; goal: string };

/** The way back, the last step of every message. */
const back = (d: string, name: string, how: string) =>
  `Tell me to open nextanalytica, the project ${d}, Connections, ${name}, and ${how}.`;

const SETUPS: Record<string, Write> = {
  gsc: d => ({
    line: `${d} isn’t in Search Console yet`,
    goal: `Set up Google Search Console for ${d}, so nextanalytica can read its search data.`,
    steps: [
      `Check first: ask me whether ${d} is already in Search Console (search.google.com/search-console). If it is, go to step 6.`,
      `Ask me how to prove the site is mine, and say the difference in two lines. DNS: a Domain property, which covers every address under ${d} (www, http, its subdomains) and needs access to ${d}'s DNS. A tag in the site's code: a URL-prefix property for https://${d}/ only, the same data when the site lives on that one address and sends www and http there, and it needs a change to the site and a deploy. If the site already has a Google Analytics 4 tag I can edit, a URL-prefix property can be verified through it with no change at all. Recommend DNS when I can reach it.`,
      `Signing in to Google is my step. Tell me to open search.google.com/search-console and click Add property. For DNS: Domain, type ${d}, copy the TXT record it shows; if Google offers to add the record itself at my DNS provider (it does for some, Cloudflare among them), let me use that and go to step 5. For a tag: URL prefix, type https://${d}/, choose HTML tag and copy the meta tag. Wait until I paste it here.`,
      `For DNS: add the TXT record to ${d}'s DNS. Find where it is (dig NS ${d}); if you can reach that provider (a connector, an API token, infrastructure code in this repo), show me the exact record and ask before adding it, otherwise give me the exact steps in its dashboard. For a tag: add the meta tag to the head of every page, in the shared layout, so it is in the HTML the server sends (not added later by JavaScript). Show me the change and ask before you commit or deploy it.`,
      `Check it is public (dig TXT ${d}, or curl -s https://${d}/ | grep google-site-verification), then tell me to click Verify in Search Console. Keep the record or the tag for good: removing it later loses the verification.`,
      back(d, "Google Search Console", `choose ${d} (the Domain property, or https://${d}/ for a URL prefix). Search data starts to arrive within a few days`),
    ],
  }),
  ga4: d => ({
    line: `No Google Analytics property for ${d} yet`,
    goal: `Set up Google Analytics 4 for ${d}, so nextanalytica can read its sessions and key events next to its own numbers.`,
    steps: [
      `Check first: ask me whether ${d} already has a Google Analytics 4 property with a web data stream for https://${d}. If it does, go to step 4.`,
      `Signing in to Google is my step. Tell me to open analytics.google.com, Admin, Create, Property, name it ${d}, then add a Web data stream for https://${d} and copy its Measurement ID (G-…). Wait until I paste it here.`,
      `Add the Google tag with that ID to every page of ${d}: in the shared layout next to the nextanalytica tag, or in Google Tag Manager if the site uses it. If the site asks visitors for consent, load it only after a yes, like its other tags. Show me the change and ask before you commit or deploy it. Once it's live, tell me to check Reports, Realtime in Google Analytics.`,
      back(d, "Google Analytics 4", `choose the property whose web stream is ${d}. It has data from the day the tag went live`),
    ],
  }),
  gads: d => ({
    line: "No Google Ads account yet",
    goal: `Set up Google Ads for ${d}, so nextanalytica can read spend, clicks and campaigns next to the visits they bring.`,
    steps: [
      `Check first: ask me whether I already have a Google Ads account for ${d}. If I do, go to step 4.`,
      `Creating the account and its billing are my steps. Tell me to open ads.google.com and create the account without a campaign (if Google offers a campaign first, look for the link to skip it or switch to Expert Mode). The country, time zone and currency can't change later, so I pick the ones I'll keep. Billing waits until I'm ready to spend.`,
      `Tell me to check Admin, Account settings, Auto-tagging is on, so visits from ads show up as paid search in nextanalytica. If I want ad conversions too, offer to add the Google tag with a conversion for ${d}'s main conversion; show me the change and ask first.`,
      back(d, "Google Ads", "connect with the Google account that can see it"),
    ],
  }),
  meta: d => ({
    line: "No Meta ad account yet",
    goal: `Set up a Meta ad account for ${d}, so nextanalytica can read Facebook and Instagram spend and campaigns.`,
    steps: [
      `Check first: ask me whether I already have a Meta ad account for ${d}. If I do, go to step 4.`,
      `Signing in to Meta and billing are my steps. Tell me to open business.facebook.com, create a business portfolio if I have none, then Settings, Accounts, Ad accounts, Add, Create a new ad account. Its currency and time zone can't change later, so I pick the ones I'll keep.`,
      `Tell me to tag each ad's link with UTM parameters (utm_source=facebook, utm_medium=paid_social, utm_campaign={{campaign.name}}), so the visits show up by campaign in nextanalytica. If I want Meta's own conversions too, offer to add the Meta Pixel to ${d}, loaded only after the visitor's consent if the site asks for it; show me the change and ask first.`,
      back(d, "Meta Ads", "connect with the Facebook account that can see the ad account"),
    ],
  }),
  stripe: d => ({
    line: "Not on Stripe yet, or payments not tied to visits",
    goal: `Set up Stripe for ${d}, so nextanalytica can tie each payment to the visit it came from.`,
    steps: [
      `Check first: ask me whether ${d} already takes payments with Stripe. If it does, go to step 3.`,
      `Creating the Stripe account is my step: business details, identity and the bank account are mine to enter at dashboard.stripe.com/register. Never ask me for them.`,
      `Tie payments to visits in ${d}'s code: where a payment is created, add the metadata na_distinct_id with the same user id the site passes to nextanalytica.identify(), and na_landing_route, na_utm_source and na_utm_campaign if the site keeps them (for Checkout: payment_intent_data.metadata). If the site doesn't call nextanalytica.identify() yet, add it where people sign in. Show me the change and ask before you commit or deploy it. After a test payment, check in the Stripe dashboard that its charge carries the metadata.`,
      back(d, "Stripe", "connect the Stripe account"),
    ],
  }),
  "bing-webmaster": d => ({
    line: `${d} isn’t in Bing Webmaster Tools yet`,
    goal: `Set up Bing Webmaster Tools for ${d}, so nextanalytica can read Bing searches and the pages Bing can't index.`,
    steps: [
      `Check first: ask me whether ${d} is already in Bing Webmaster Tools. If it is, go to step 4.`,
      `Signing in is my step. Tell me to open bing.com/webmasters. If ${d} is already in Google Search Console, the fastest way is Import from Google Search Console, then go to step 4. Otherwise: Add your site manually, https://${d}/, and copy the verification it offers (a meta tag or a DNS CNAME record). Wait until I paste it here.`,
      `Add that verification: the meta tag in the head of ${d}'s shared layout, or the record at ${d}'s DNS provider. Show me the change and ask first, then tell me to click Verify.`,
      `Tell me to open Bing Webmaster Tools, Settings, API access, and copy the API key. ${back(d, "Bing Webmaster Tools", "paste the key there")}`,
    ],
  }),
  "chatgpt-ads": d => ({
    line: "No ChatGPT Ads account yet",
    goal: `Set up ChatGPT Ads for ${d}, so nextanalytica can read its spend next to the visits and sales it brings.`,
    steps: [
      `Check first: ask me whether I already advertise ${d} in ChatGPT Ads (Ads Manager). If I do, go to step 3.`,
      `Signing up and billing are my steps: tell me to open ChatGPT Ads Manager and create the ad account for ${d}; wait until I'm done.`,
      `Make the clicks show up by campaign: tell me to set the account's tracking template to utm_source=chatgpt&utm_medium=cpc&utm_campaign={campaign_id}, and keep the oppref parameter OpenAI adds; nextanalytica's tag reads both.`,
      `Tell me to open Ads Manager, Settings, API keys, and create a key. ${back(d, "ChatGPT Ads", "paste the key there")}`,
    ],
  }),
  shopify: d => ({
    line: "No Shopify orders yet",
    goal: `Connect the Shopify shop of ${d}, so nextanalytica counts its paid orders and the channel each buyer came from.`,
    steps: [
      `Check first: ask me whether ${d} runs on Shopify, and its myshopify.com address (Shopify admin, Settings, Domains). With the app, the tag comes from its app embed: nothing goes into the theme's code.`,
      `Installing the nextanalytica app is my step: tell me to install it on the shop (the install link nextanalytica sends, or the Shopify App Store), then open Shopify admin, Apps, nextanalytica, and click Connect nextanalytica.`,
      `Tell me to choose this project (${d}) on the nextanalytica page that opens, then back in Shopify to click "Turn on the nextanalytica app embed in your theme", turn it on and Save. Check with me that the app's page says the shop is linked.`,
      `Without the app (if I'd rather not install it): tell me to create my own app in Shopify's Dev Dashboard (dev.shopify.com, scopes read_orders,read_customers, distribution Custom) and copy its Client ID and Client secret. ${back(d, "Shopify", "paste the shop's myshopify.com address, the Client ID and the Client secret there")}`,
    ],
  }),
  odoo: d => ({
    line: "Odoo doesn’t know where leads came from yet",
    goal: `Set up Odoo for ${d}, so nextanalytica can tie its orders and leads to the campaigns they came from.`,
    steps: [
      `Check first: ask me whether I already use Odoo 19 or later with Sales or CRM, and whether ${d}'s forms and shop run on Odoo Website. If Odoo is new to me, signing up and billing are my steps (odoo.com); the external API needs a plan that includes it.`,
      `Make the campaign reach Odoo. If ${d} runs on Odoo Website, Odoo records the utm_source and utm_campaign of a visit on the lead or order itself: tell me to tag my ad and newsletter links with UTM parameters. If ${d} is another site that sends leads or orders to Odoo, add the visit's utm_source, utm_medium and utm_campaign to what it sends (Odoo's Source, Medium and Campaign fields, by name). Show me the change and ask first.`,
      `Add nextanalytica's tag to ${d} if it isn't there yet (on Odoo Website: the head code in the website's settings). Show me where and ask first.`,
      `Tell me to make an API key for a user who can read Sales and CRM (better a user just for this): avatar, My Preferences, Account Security, New API Key. ${back(d, "Odoo", "paste the address and the key there")}`,
    ],
  }),
};

/** Any other source we open: the same shape, without the source's own steps. */
const general = (name: string): Write => d => ({
  line: `No ${name} account yet`,
  goal: `Help me set up ${name} for ${d}, so nextanalytica can read it.`,
  steps: [
    `Check first: ask me whether I already have a ${name} account that covers ${d}. If I do, go to step 3.`,
    `Signing up, billing and identity are my steps. Tell me where to sign up and what to choose for ${d}, and wait until I'm done. If ${d}'s code or DNS needs a change for ${name}, show it to me and ask first.`,
    back(d, name, "connect"),
  ],
});

/** The kinds with their own steps (the rest get the general message). */
export const SETUP_KINDS = Object.keys(SETUPS);

/** The help for a source and a site, or undefined for a kind we don't know. */
export function sourceSetup(kind: string, domain: string): SourceSetup | undefined {
  const x = sourceByKind(kind);
  if (!x) return undefined;
  const w = (SETUPS[kind] ?? general(x.name))(domain);
  return { line: w.line, prompt: [w.goal, ...w.steps.map((s, i) => `${i + 1}. ${s}`)].join("\n") };
}
