/**
 * The source catalogue (BACKLOG E8.7, D20; prototype `sources.js`): the data we copy and keep 13 months for your agent
 * to read. Each signs in with its vendor; nothing here is a secret.
 *
 * The v1 sources come first. After them, the sources we list and don't offer yet: each signs in as
 * "other", which no app of ours answers, so the Sources window shows it "Not open yet" until we build its sign-in and
 * sync (the work is tracked in the source integrations tracker, BACKLOG E8.9).
 */
export type SourceCategory = "ads" | "analytics" | "revenue" | "search" | "issues" | "code-review" | "errors" | "support" | "database"
  | "security" | "feedback" | "reviews" | "incidents" | "data-quality";
/** How the person connects: a vendor's OAuth app of ours, an API key from their own account (`key`), or not yet (`other`). */
export type SignIn = "google" | "facebook" | "key" | "other";
/** `reads` stands in for the category's "What we read" when one source reads something else. */
export interface CatalogSource { kind: string; name: string; cat: SourceCategory; desc: string; site: string; signIn: SignIn; reads?: string[];
  /** For a `key` sign-in: where in the vendor's own app the person finds the key. */
  keyHelp?: string;
  /** For a `key` sign-in: what the vendor calls the secret, when it isn't "API key" (Shopify's "Client secret"). */
  keyLabel?: string;
  /** For a `key` sign-in that needs more than the key: the person's own server (Odoo: address, database), or the shop and app (Shopify: domain, Client ID). */
  keyFields?: KeyField[] }
export interface KeyField { id: "url" | "db" | "shop" | "client_id"; label: string; placeholder: string; optional?: boolean }

export const SOURCE_CATEGORIES: { id: SourceCategory; name: string }[] = [
  { id: "ads", name: "Ad accounts" },
  { id: "analytics", name: "Web analytics" },
  { id: "revenue", name: "Revenue & CRM" },
  { id: "search", name: "Search analytics" },
  { id: "issues", name: "Issue tracking" },
  { id: "code-review", name: "Code review" },
  { id: "errors", name: "Error tracking" },
  { id: "support", name: "Support" },
  { id: "database", name: "Database performance" },
  { id: "security", name: "Security" },
  { id: "feedback", name: "Product feedback" },
  { id: "reviews", name: "Reviews" },
  { id: "incidents", name: "Incidents" },
  { id: "data-quality", name: "Data quality" },
];

/** The v1 sources (D20). */
const V1: CatalogSource[] = [
  { kind: "gads", name: "Google Ads", cat: "ads", desc: "Spend, clicks and campaigns, every day.", site: "ads.google.com", signIn: "google",
    // the Google Ads adapter (in ee/): campaign and ad_group_ad reports, click_view for our own visits' gclids
    reads: ["Spend, impressions, clicks, conversions and conversion value by campaign, ad group and ad, by day", "The ad behind each click that landed on your site; never other people's clicks", "Read-only: we never change your ads"] },
  { kind: "meta", name: "Meta Ads", cat: "ads", desc: "Facebook and Instagram campaigns and spend.", site: "facebook.com", signIn: "facebook",
    reads: ["Spend, impressions, clicks, purchases and purchase value by campaign, ad set and ad, by day", "Each ad's URL parameters, to find the ads that don't name themselves in a visit", "Read-only: we never change your ads"] },
  { kind: "li", name: "LinkedIn Ads", cat: "ads", desc: "Campaigns, spend and lead forms.", site: "linkedin.com", signIn: "other" },
  { kind: "tt", name: "TikTok Ads", cat: "ads", desc: "Campaigns and spend.", site: "tiktok.com", signIn: "other" },
  { kind: "msads", name: "Microsoft Ads", cat: "ads", desc: "Bing campaigns and spend.", site: "ads.microsoft.com", signIn: "other" },
  { kind: "chatgpt-ads", name: "ChatGPT Ads", cat: "ads", desc: "Campaigns, spend and conversions of ads in ChatGPT.", site: "chatgpt.com", signIn: "key",
    keyHelp: "In ChatGPT Ads Manager: Settings, API keys, create a key and copy it. We only read reports with it." },
  { kind: "ga4", name: "Google Analytics 4", cat: "analytics", desc: "Sessions and conversions, by day and source.", site: "analytics.google.com", signIn: "google",
    // its history is imported and kept while the project exists (apps/worker/src/sources/history.ts)
    reads: ["Sessions and key events by source, pages, countries and devices, by day", "Its history back to the property’s start, kept while the project exists"] },
  // Stripe's read_only Connect OAuth is for extensions only (docs.stripe.com/connect/oauth-reference): the customer makes a restricted key
  { kind: "stripe", name: "Stripe", cat: "revenue", desc: "Payments, tied to the visit they came from.", site: "stripe.com", signIn: "key",
    reads: ["Charges and refunds of the last 30 days, then every hour, in their own currency", "The visit a payment came from, when your site passes it in the charge's metadata"],
    keyLabel: "restricted key",
    keyHelp: "In Stripe: Developers, API keys, Create restricted key. Set Charges and Refunds: Read, leave everything else None, and copy the key (rk_live_...). Step by step: nextanalytica.app/docs/sources/stripe" },
  { kind: "hubspot-crm", name: "HubSpot CRM", cat: "revenue", desc: "Deals and the page they started on.", site: "hubspot.com", signIn: "other" },
  { kind: "odoo", name: "Odoo", cat: "revenue", desc: "Orders and leads, with the campaign they came from.", site: "odoo.com", signIn: "key",
    reads: ["Confirmed and cancelled sales orders, with their amount and campaign", "Leads and opportunities: new, won and lost, with the campaign"],
    keyHelp: "In Odoo: click your avatar, My Preferences, Account Security, New API Key. Needs Odoo 19 or later and a plan with the external API.",
    keyFields: [{ id: "url", label: "Odoo address", placeholder: "https://yourcompany.odoo.com" }, { id: "db", label: "Database", placeholder: "Only if your server has several", optional: true }] },
  { kind: "shopify", name: "Shopify", cat: "revenue", desc: "Paid orders, with the channel Shopify recorded for the buyer's visit.", site: "shopify.com", signIn: "key",
    reads: ["Paid orders of the last 30 days, then every hour: number, total after refunds, currency", "The channel, campaign and landing page Shopify recorded for the buyer's visit; never the buyer's name, email or address"],
    keyLabel: "Client secret",
    keyHelp: "From your own app in Shopify's Dev Dashboard (scope read_orders, distribution Custom), its Settings. Step by step: nextanalytica.app/docs/sources/shopify",
    keyFields: [{ id: "shop", label: "Shop domain", placeholder: "yourshop.myshopify.com" }, { id: "client_id", label: "Client ID", placeholder: "From the app's Settings" }] },
  { kind: "gsc", name: "Google Search Console", cat: "search", desc: "Fix pages that rank in Google but lose clicks.", site: "search.google.com", signIn: "google",
    reads: ["Queries, clicks, impressions and position, by page", "Its last 16 months, kept while the project exists"] },
];

type Later = [kind: string, name: string, site: string, desc: string, reads?: string[]];
/** Listed, not offered: no app of ours signs in as "other". */
const later = (cat: SourceCategory, rows: Later[]): CatalogSource[] =>
  rows.map(([kind, name, site, desc, reads]) => ({ kind, name, cat, desc, site, signIn: "other", ...(reads ? { reads } : {}) }));

const AUDIT = "We keep the last 13 months, like everything else";

/** The sources we list and don't offer yet (gathered 17 November 2026), by category. */
const LATER: CatalogSource[] = [
  ...later("search", [
    ["ahrefs", "Ahrefs", "ahrefs.com", "Fix errors and warnings from your latest site audit.", ["Errors and warnings from your latest site audit, by page", AUDIT]],
    ["bing-webmaster", "Bing Webmaster Tools", "bing.com", "Fix pages that Bing can’t crawl or index.", ["Queries, clicks and impressions in Bing, by page", "Pages Bing can’t crawl or index", AUDIT]],
    ["semrush", "Semrush", "semrush.com", "Fix issues from your latest site audit.", ["Issues from your latest site audit, by page", AUDIT]],
  ]),
  ...later("issues", [
    ["github-issues", "GitHub issues", "github.com", "Issues filed in GitHub."],
    ["linear", "Linear", "linear.app", "Issues tracked in Linear."],
    ["jira", "Jira", "atlassian.com", "New issues and their updates."],
    ["asana", "Asana", "asana.com", "New tasks and their updates."],
    ["azure-devops", "Azure DevOps", "dev.azure.com", "New work items."],
    ["bugherd", "BugHerd", "bugherd.com", "New bug reports and tasks."],
    ["clickup", "ClickUp", "clickup.com", "New tasks and their updates."],
    ["gitea", "Gitea", "gitea.com", "New issues and their updates."],
    ["gitlab", "GitLab", "gitlab.com", "New issues and their updates."],
    ["monday", "monday.com", "monday.com", "New items and their updates."],
    ["plane", "Plane", "plane.so", "New issues and their updates."],
    ["shortcut", "Shortcut", "shortcut.com", "New stories and their updates."],
    ["trello", "Trello", "trello.com", "New cards and their updates."],
    ["wrike", "Wrike", "wrike.com", "New tasks and their updates."],
  ]),
  ...later("code-review", [
    ["cursor-bugbot", "Cursor Bugbot", "cursor.com", "Bugs that Bugbot finds in pull requests."],
  ]),
  ...later("errors", [
    ["sentry", "Sentry", "sentry.io", "New and reopened errors."],
    ["airbrake", "Airbrake", "airbrake.io", "New unresolved errors."],
    ["appsignal", "AppSignal", "appsignal.com", "New errors, slow actions and anomaly alerts."],
    ["azure-app-insights", "Azure Application Insights", "azure.microsoft.com", "New and recurring exceptions."],
    ["bugsnag", "Bugsnag", "bugsnag.com", "New and reopened errors."],
    ["checkly", "Checkly", "checklyhq.com", "Checks that keep failing."],
    ["datadog", "Datadog", "datadoghq.com", "Open error issues and firing monitors."],
    ["google-play", "Google Play Console", "play.google.com", "Crashes and ANRs in your Android apps."],
    ["honeybadger", "Honeybadger", "honeybadger.io", "New and reopened errors."],
    ["mux", "Mux", "mux.com", "Video playback errors that keep coming back."],
    ["newrelic", "New Relic", "newrelic.com", "Recurring errors and alert issues."],
    ["raygun", "Raygun", "raygun.com", "New and reopened errors."],
    ["roark", "Roark", "roark.ai", "Open issues in your voice and chat agents."],
    ["rollbar", "Rollbar", "rollbar.com", "New and reopened errors."],
    ["trigger-dev", "Trigger.dev", "trigger.dev", "Background tasks that fail."],
  ]),
  ...later("support", [
    ["zendesk", "Zendesk", "zendesk.com", "Incoming tickets."],
    ["decagon", "Decagon", "decagon.ai", "Customer messages in AI agent conversations."],
    ["dixa", "Dixa", "dixa.com", "Incoming support conversations."],
    ["dynamics-365", "Dynamics 365", "dynamics.microsoft.com", "Open support cases."],
    ["freshdesk", "Freshdesk", "freshdesk.com", "Incoming support tickets."],
    ["freshservice", "Freshservice", "freshservice.com", "Incoming support tickets."],
    ["front", "Front", "front.com", "Incoming support conversations."],
    ["gorgias", "Gorgias", "gorgias.com", "Incoming support tickets."],
    ["helpscout", "Help Scout", "helpscout.com", "Open support conversations."],
    ["hubspot-tickets", "HubSpot tickets", "hubspot.com", "Incoming support tickets."],
    ["intercom", "Intercom", "intercom.com", "Incoming support conversations."],
    ["intercom-tickets", "Intercom tickets", "intercom.com", "Open support tickets."],
    ["kustomer", "Kustomer", "kustomer.com", "Incoming support conversations."],
    ["plain", "Plain", "plain.com", "Incoming support conversations."],
    ["pylon", "Pylon", "usepylon.com", "Open support issues."],
    ["vitally", "Vitally", "vitally.io", "Incoming customer conversations."],
    ["zoho-crm", "Zoho CRM", "zoho.com", "Open support cases."],
  ]),
  ...later("database", [
    ["pganalyze", "pganalyze", "pganalyze.com", "Slow Postgres queries and index suggestions."],
  ]),
  ...later("security", [
    ["aws-guardduty", "AWS GuardDuty", "aws.amazon.com", "New security findings."],
    ["aws-inspector", "AWS Inspector", "aws.amazon.com", "New security findings."],
    ["aws-macie", "AWS Macie", "aws.amazon.com", "Sensitive data and S3 bucket policy findings."],
    ["aws-security-hub", "AWS Security Hub", "aws.amazon.com", "New security findings."],
    ["checkmarx", "Checkmarx", "checkmarx.com", "New security and code-quality findings."],
    ["dynatrace-appsec", "Dynatrace Application Security", "dynatrace.com", "Open vulnerabilities that Dynatrace finds."],
    ["gitguardian", "GitGuardian", "gitguardian.com", "Secrets leaked in your code."],
    ["github-code-scanning", "GitHub code scanning", "github.com", "New code scanning alerts."],
    ["github-dependabot", "GitHub Dependabot", "github.com", "New alerts for vulnerable dependencies."],
    ["github-secret-scanning", "GitHub secret scanning", "github.com", "New alerts for exposed secrets."],
    ["infisical", "Infisical", "infisical.com", "Secrets leaked in your repositories."],
    ["jfrog-xray", "JFrog Xray", "jfrog.com", "Security and license violations in your artifacts."],
    ["lacework", "Lacework", "lacework.com", "New security and code-quality findings."],
    ["ms-defender-cloud-apps", "Microsoft Defender for Cloud Apps", "microsoft.com", "New security findings."],
    ["orca", "Orca Security", "orca.security", "New security findings."],
    ["rapid7", "Rapid7 InsightVM", "rapid7.com", "New security findings."],
    ["semgrep", "Semgrep", "semgrep.dev", "New security and code-quality findings."],
    ["semgrep-supply-chain", "Semgrep Supply Chain", "semgrep.dev", "Vulnerabilities your code actually reaches in its dependencies."],
    ["sentinelone", "SentinelOne", "sentinelone.com", "New threats found on your endpoints."],
    ["snyk", "Snyk", "snyk.io", "New security and code-quality findings."],
    ["sonarcloud", "SonarCloud", "sonarcloud.io", "New security and code-quality findings."],
    ["sonarqube", "SonarQube", "sonarsource.com", "New security and code-quality findings."],
    ["tenable", "Tenable Vulnerability Management", "tenable.com", "New security findings."],
    ["veracode", "Veracode", "veracode.com", "New security and code-quality findings."],
    ["veracode-sca", "Veracode SCA", "veracode.com", "Vulnerable open-source dependencies."],
  ]),
  ...later("feedback", [
    ["aha", "Aha!", "aha.io", "Product feedback and feature requests."],
    ["asknicely", "AskNicely", "asknicely.com", "Product feedback and feature requests."],
    ["beamer", "Beamer", "getbeamer.com", "Product feedback and feature requests."],
    ["beamer-nps", "Beamer NPS", "getbeamer.com", "NPS comments."],
    ["bettermode", "Bettermode", "bettermode.com", "Product feedback and feature requests."],
    ["canny", "Canny", "canny.io", "Product feedback and feature requests."],
    ["chameleon", "Chameleon", "chameleon.io", "Open-ended survey answers."],
    ["discourse", "Discourse", "discourse.org", "Product feedback and feature requests."],
    ["featurebase", "Featurebase", "featurebase.app", "Product feedback and feature requests."],
    ["featurebase-surveys", "Featurebase surveys", "featurebase.app", "Open-ended survey answers."],
    ["formbricks", "Formbricks", "formbricks.com", "Open-ended survey answers."],
    ["frill", "Frill", "frill.co", "Product feedback and feature requests."],
    ["gainsight-px", "Gainsight PX", "gainsight.com", "Product feedback and feature requests."],
    ["langsmith", "LangSmith", "smith.langchain.com", "Feedback on your AI features."],
    ["mintlify", "Mintlify", "mintlify.com", "Feedback on your docs."],
    ["productboard", "Productboard", "productboard.com", "Product feedback and feature requests."],
    ["qualtrics", "Qualtrics", "qualtrics.com", "Open-ended survey answers."],
    ["retently", "Retently", "retently.com", "Product feedback and NPS comments."],
    ["sleekplan", "Sleekplan", "sleekplan.com", "Product feedback and feature requests."],
    ["sprig", "Sprig", "sprig.com", "Product feedback and survey answers."],
    ["surveymonkey", "SurveyMonkey", "surveymonkey.com", "Open-ended survey answers."],
    ["surveysparrow", "SurveySparrow", "surveysparrow.com", "Open-ended survey answers."],
    ["survicate", "Survicate", "survicate.com", "Open-ended survey answers."],
    ["typeform", "Typeform", "typeform.com", "Open-ended survey answers."],
    ["usersnap", "Usersnap", "usersnap.com", "Product feedback submissions."],
    ["uservoice", "UserVoice", "uservoice.com", "Product feedback and feature requests."],
    ["uservoice-nps", "UserVoice NPS", "uservoice.com", "NPS comments."],
    ["vitally-nps", "Vitally NPS", "vitally.io", "NPS comments."],
  ]),
  ...later("reviews", [
    ["appfigures", "Appfigures", "appfigures.com", "New app store reviews."],
    ["appfollow", "AppFollow", "appfollow.io", "New app store reviews."],
    ["etsy", "Etsy", "etsy.com", "New product reviews."],
    ["g2", "G2", "g2.com", "New product reviews."],
    ["gumroad", "Gumroad", "gumroad.com", "New product reviews."],
    ["judgeme", "Judge.me", "judge.me", "New product reviews."],
    ["okendo", "Okendo", "okendo.io", "New product reviews."],
    ["trustpilot", "Trustpilot", "trustpilot.com", "New reviews of your company."],
    ["trustpilot-products", "Trustpilot product reviews", "trustpilot.com", "New reviews of your products."],
    ["woocommerce", "WooCommerce", "woocommerce.com", "New product reviews."],
    ["yotpo", "Yotpo", "yotpo.com", "New product reviews."],
  ]),
  ...later("incidents", [
    ["cloudwatch", "Amazon CloudWatch", "aws.amazon.com", "Alarms as they start firing."],
    ["betterstack", "Better Stack", "betterstack.com", "New incidents and on-call alerts."],
    ["cronitor", "Cronitor", "cronitor.io", "Failing jobs and monitors."],
    ["dynatrace", "Dynatrace", "dynatrace.com", "Open problems that Dynatrace finds."],
    ["firehydrant", "FireHydrant", "firehydrant.com", "New incidents."],
    ["firehydrant-alerts", "FireHydrant alerts", "firehydrant.com", "On-call alerts not linked to an incident."],
    ["grafana-irm", "Grafana IRM", "grafana.com", "New incidents."],
    ["grafana-irm-alerts", "Grafana IRM alert groups", "grafana.com", "New on-call alert groups."],
    ["incident-io", "incident.io", "incident.io", "New incidents."],
    ["incident-io-alerts", "incident.io alerts", "incident.io", "New on-call alerts."],
    ["instatus", "Instatus", "instatus.com", "New incidents on your status page."],
    ["logicmonitor", "LogicMonitor", "logicmonitor.com", "New infrastructure alerts."],
    ["opsgenie", "Opsgenie", "opsgenie.com", "New incidents and on-call alerts."],
    ["pagerduty", "PagerDuty", "pagerduty.com", "New incidents and on-call alerts."],
    ["rootly", "Rootly", "rootly.com", "New incidents."],
    ["rootly-alerts", "Rootly alerts", "rootly.com", "New on-call alerts."],
    ["servicenow", "ServiceNow", "servicenow.com", "New incidents and on-call alerts."],
    ["solarwinds-service-desk", "SolarWinds Service Desk", "solarwinds.com", "New incidents and on-call alerts."],
    ["splunk-observability", "Splunk Observability Cloud", "splunk.com", "Incidents that your detectors open."],
    ["squadcast", "Squadcast", "squadcast.com", "New incidents and on-call alerts."],
    ["statuspage", "Statuspage", "statuspage.io", "New incidents on your status page."],
    ["uptimerobot", "UptimeRobot", "uptimerobot.com", "Downtime on your monitors."],
    ["xmatters", "xMatters", "xmatters.com", "New incidents and on-call alerts."],
    ["zenduty", "Zenduty", "zenduty.com", "New incidents and on-call alerts."],
  ]),
  ...later("data-quality", [
    ["bigeye", "Bigeye", "bigeye.com", "New data quality alerts and issues."],
    ["monte-carlo", "Monte Carlo", "montecarlodata.com", "New data quality alerts and issues."],
  ]),
];

/** Sources from the later list that connect today with the person's own API key (no app of ours, no review). */
const BY_KEY: Record<string, string> = {
  "bing-webmaster": "In Bing Webmaster Tools: Settings, API access, then copy the API key.",
};
export const SOURCES: CatalogSource[] = [...V1, ...LATER.map(x => BY_KEY[x.kind] ? { ...x, signIn: "key" as const, keyHelp: BY_KEY[x.kind] } : x)];
/** The kinds of ad source: what the ad-account meter counts when they are connected. */
export const AD_KINDS: readonly string[] = SOURCES.filter(s => s.cat === "ads").map(s => s.kind);
/** The rows the cloud implements beyond the open ones. A build with no implementation for one says IN_CLOUD there. */
export const CLOUD_SOURCES: readonly string[] = ["gads", "meta", "chatgpt-ads", "stripe", "odoo", "shopify"];
export const SOURCE_RECOMMENDED = ["gads", "meta", "gsc"];

/** "What we read", per category (prototype `READS`). */
export const SOURCE_READS: Record<SourceCategory, string[]> = {
  ads: ["Campaigns, ad groups and keywords", "Spend, clicks, impressions and conversions, by day", "Read-only: we never change your ads"],
  analytics: ["Sessions and conversions, by day and source", "We keep the last 13 months, like everything else"],
  revenue: ["Payments or deals, with the page they started on", "Amounts in their own currency"],
  search: ["Queries, clicks, impressions and position, by page", "We keep the last 13 months, like everything else"],
  issues: ["New issues and their updates: title, status and labels", "Read-only: we never change your issues"],
  "code-review": ["Bugs found in pull requests, with the file they’re in", "Read-only: we never comment or change code"],
  errors: ["New, reopened and recurring errors, with how often they happen", "We keep the last 13 months, like everything else"],
  support: ["New and open conversations and tickets", "Read-only: we never reply or change them"],
  database: ["Slow queries and index suggestions", "We keep the last 13 months, like everything else"],
  security: ["New findings, with severity and where they are", "Read-only: we never change your settings"],
  feedback: ["Feature requests, feedback, survey answers and NPS comments", "We keep the last 13 months, like everything else"],
  reviews: ["New reviews, with rating and text", "Read-only: we never reply to reviews"],
  incidents: ["Incidents, alerts and downtime, with when they started and ended", "Read-only: we never acknowledge or resolve them"],
  "data-quality": ["Data quality alerts and issues, with the table they’re on", "We keep the last 13 months, like everything else"],
};

/**
 * The vendors' API versions the ad sources speak (their adapters are in ee/, where a setting can override each).
 * Checked 2026-11-30: Google Ads v26 (sunset November 2027; v21 is gone, the oldest live is v23), and Meta's Graph and
 * Marketing API v27.0 (Marketing v21.0 expired 2025-09-09). Raise them from the vendors' release notes.
 */
export const GOOGLE_ADS_API_VERSION = "v26";
export const META_GRAPH_VERSION = "v27.0";
/** A version from the environment, or ours: compose passes an unset one as "". */
export const apiVersion = (env: string | undefined, ours: string) => env?.trim() || ours;

export const sourceByKind = (kind: string) => SOURCES.find(s => s.kind === kind);
/** A source's "What we read": its own, or its category's. */
export const sourceReads = (x: CatalogSource) => x.reads ?? SOURCE_READS[x.cat];
