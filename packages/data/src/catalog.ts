/**
 * The catalog (DATA-ARCHITECTURE §7.6): every metric and dimension an agent may ask for, what it means, and where it is
 * read from. One definition per metric: `get_dashboard`, `query`, the signal rules and insights all answer from here,
 * so a number is the same everywhere. `describe_data` returns `describeCatalog()` to the agent.
 *
 * A metric is a formula over aggregates of one table. Aggregates are written once (`sum(bounces)`), and the builder
 * turns each into a conditional aggregate per period (`sumIf(bounces, <current period>)`), so the current period, the
 * comparison and the change come back from one query. Ratios are always computed from period totals.
 */

export type Unit = "count" | "money" | "ratio" | "duration" | "score" | "ms";
export type TableKey = "pages" | "acquisition" | "conversions" | "forms" | "vitals" | "errors" | "events" | "sessions" | "ads" | "search" | "bing" | "revenue" | "analytics" | "analytics_pages" | "analytics_geo" | "places" | "crawls" | "mcp";

export interface Table {
  key: TableKey;
  /** The ClickHouse table. */
  from: string;
  /** Dimension key → column (or expression) in this table. */
  dims: Partial<Record<DimKey, string>>;
  /** A note every answer from this table carries. */
  note?: string;
  /** The source whose imported history this table holds (GA4, Search Console): its metrics reach back that far. */
  history?: HistorySource;
}

/** Sources whose history is imported, by their `source.kind`. */
export type HistorySource = "ga4" | "gsc";
export const HISTORY_SOURCES: Record<HistorySource, string> = { ga4: "GA4", gsc: "Search Console" };

/** An aggregate: a ClickHouse aggregate function and its argument, e.g. ["sum", "bounces"]. */
export type Agg = [fn: string, arg: string];

export interface Metric {
  key: string;
  label: string;
  definition: string;
  unit: Unit;
  better: "up" | "down" | "none";
  table: TableKey;
  /** Named aggregates the formula uses. `{conv}` in an argument is replaced by the conversion key (quoted). */
  aggs: Record<string, Agg>;
  /** The formula over the aggregate names; plain arithmetic only. */
  formula: string;
  /** True when the metric takes a conversion key: `conversions[demo]`. */
  perConversion?: boolean;
  /** Counts people, so it covers consented and identified visitors only (§7.18). */
  people?: boolean;
  /**
   * How the metric reads by region and city: aggregates over `places` (one row per visit, from raw events), whose
   * columns are `session_id`, `person_id`, `visitor_id`, `w` (the visit's weight), `pageviews`, `bounced` and `viewed`
   * (weighted), the asked conversion's `converted` (weighted), `value_micros` and `currency`, and `srv` (1 for the
   * conversions a server sent: no visit, "(not set)"). `uniqExactVisits` and `sumVisits` count visits only (srv = 0).
   */
  place?: { aggs: Record<string, Agg>; formula: string };
}

export const DIMENSION_KEYS = [
  "day", "week", "month", "weekday",
  "hostname", "route", "path", "landing_route",
  "channel", "ai_source", "referrer_host", "utm_source", "utm_medium", "utm_campaign", "utm_term",
  "device", "browser", "os", "country", "region", "city",
  "platform", "release", "os_version", "device_model",
  "conversion", "form", "field", "error_kind", "event_type", "event_name",
  "ad_source", "campaign", "ad_group", "keyword", "search_query", "search_page", "revenue_kind", "currency",
  "in_cohort", "source_medium", "ga4_page", "visit", "attributed_channel", "ad_campaign", "ad_account", "ad_set", "ad",
  "bot_name", "bot_owner", "bot_purpose", "bot_verified", "bot_sender", "status_class",
  "mcp_tool", "mcp_client", "mcp_server", "mcp_error_kind", "mcp_release",
] as const;
export type DimKey = (typeof DIMENSION_KEYS)[number];

export const DIMENSIONS: Record<DimKey, { label: string; definition: string }> = {
  day: { label: "Day", definition: "The project's own day, in its time zone." },
  ga4_page: { label: "GA4 page", definition: "The page path as Google Analytics 4 reports it (pagePath), summed over every host of the property." },
  source_medium: { label: "Source / medium", definition: "Google Analytics 4's session source and medium, as GA4 reports it (google / organic)." },
  attributed_channel: { label: "Attributed channel", definition: "With attribution: the channel of the visit the revenue is credited to under the model and window asked (last click, first click or linear); Unattributed when no visit of the buyer is known." },
  ad_campaign: { label: "Ad campaign", definition: "With attribution: the utm_campaign of the visit the revenue is credited to; for ROAS, the campaign of the visit's ad when it is known, else the ad account's campaign its utm_campaign matches (link_campaign's links first, then by name)." },
  ad_account: { label: "Ad account", definition: "With attribution, for ROAS: the ad account of the visit's ad, or of the campaign it matches; \"<network>, account unknown\" when it matches none." },
  ad_set: { label: "Ad set", definition: "With attribution, for ROAS: the ad set (Meta) or ad group (Google Ads) of the visit's ad, with its id when two share a name; \"<campaign>, ad unknown\" for revenue whose ad isn't known, \"<campaign>, no ads\" for spend no ad carries (Performance Max and other campaigns without ads)." },
  ad: { label: "Ad", definition: "With attribution, for ROAS: the ad of the visit the revenue is credited to (Meta's from utm_content ad_<id>, or the name of exactly one ad; Google's from the gclid), by its latest name (its id when it has none), with its id when two share a name; \"<campaign>, ad unknown\" and \"<campaign>, no ads\" as for ad_set." },
  visit: { label: "Visit", definition: "Whether the revenue is tied to the visit it happened in: \"tied to a visit\" or \"not tied\". Shopify orders are tied when the tag's s.js put the visit on the cart; Stripe and Odoo rows aren't." },
  in_cohort: { label: "In the cohort", definition: "Whether the visit's person is in the spec's cohort: \"in cohort\" or \"not in cohort\". Needs cohort in the spec; visitors who haven't consented are never in one." },
  week: { label: "Week", definition: "Weeks start on Monday, in the project's time zone." },
  month: { label: "Month", definition: "Calendar month in the project's time zone." },
  weekday: { label: "Weekday", definition: "1 is Monday, 7 is Sunday." },
  hostname: { label: "Hostname", definition: "The site's host the page was on (main domain or a subdomain)." },
  route: { label: "Route", definition: "The page path with ids folded, e.g. /blog/:slug." },
  path: { label: "Path", definition: "The page path as visited, without the query string." },
  landing_route: { label: "Landing page", definition: "The route of the first page of the visit." },
  channel: { label: "Channel", definition: "Where the visit came from, by our fixed rules (CHANNELS). AI assistants is undercounted: apps that strip the referrer and add no UTM land in Direct." },
  ai_source: { label: "AI assistant", definition: "Which AI assistant sent the visit (chatgpt, perplexity, claude, gemini, copilot, ...)." },
  referrer_host: { label: "Referrer", definition: "The host of the page that linked to the site." },
  utm_source: { label: "UTM source", definition: "utm_source of the landing page." },
  utm_medium: { label: "UTM medium", definition: "utm_medium of the landing page." },
  utm_campaign: { label: "UTM campaign", definition: "utm_campaign of the landing page." },
  utm_term: { label: "UTM term", definition: "utm_term of the landing page; usually the ad keyword." },
  device: { label: "Device", definition: "desktop, mobile, tablet or other." },
  browser: { label: "Browser", definition: "The browser's family." },
  os: { label: "Operating system", definition: "The operating system's family." },
  country: { label: "Country", definition: "From the IP address, which is then dropped." },
  region: { label: "Region", definition: "The visit's region (state, province), from the IP address, which is then dropped: \"Lviv, UA\", the name and the country. A filter takes that, the bare name or the ISO code (UA-46), in any case. A visit without one, and a conversion a server sent, is \"(not set)\". With visits, visitors, pageviews, bounce_rate and the conversions metrics only." },
  city: { label: "City", definition: "The visit's city, from the IP address, which is then dropped: \"Portland, Oregon, US\", the name, the region and the country, or \"Lviv, UA\" when the region is empty or has the city's name. A filter takes that, the bare name or \"<city>, <country>\" (\"Portland, US\" is both Portlands), in any case. A visit without one, and a conversion a server sent, is \"(not set)\". With visits, visitors, pageviews, bounce_rate and the conversions metrics only." },
  platform: { label: "Platform", definition: "web, ios or android." },
  release: { label: "Release", definition: "The release the visit ran: an app's version and build (1.4.0+57) or the web tag's data-release. Empty when none was set. Web visits from before this dimension was added read empty, even when data-release was set." },
  os_version: { label: "OS version", definition: "The phone's operating system version, as the phone says it. Apps only." },
  device_model: { label: "Device model", definition: "The phone's model, e.g. iPhone15,2 or Pixel 8. Apps only." },
  conversion: { label: "Conversion", definition: "A conversion key from the project's conversion definitions." },
  form: { label: "Form", definition: "The form's id or name." },
  field: { label: "Field", definition: "A form field's name or label, never its value." },
  error_kind: { label: "Error kind", definition: "script_error, request_failed (a failed request of the app's own) or not_found." },
  event_type: { label: "Event type", definition: "pageview, leave, click, form, vital, error, custom, order." },
  event_name: { label: "Event name", definition: "The name of a custom or click event." },
  ad_source: { label: "Ad source", definition: "google_ads, meta_ads, linkedin_ads, tiktok_ads, microsoft_ads." },
  campaign: { label: "Ad campaign", definition: "The ad platform's campaign name." },
  ad_group: { label: "Ad group", definition: "The ad platform's ad group or ad set name." },
  keyword: { label: "Keyword", definition: "The ad keyword, where the platform has one." },
  search_query: { label: "Search query", definition: "A Google Search Console query." },
  search_page: { label: "Search page", definition: "The page Google Search Console reports, as a URL." },
  revenue_kind: { label: "Revenue kind", definition: "payment, refund, order, deal (won or lost) or lead." },
  currency: { label: "Currency", definition: "The original currency of a money amount." },
  bot_name: { label: "AI crawler", definition: "The crawler's name as it announces itself, e.g. GPTBot, ClaudeBot, PerplexityBot." },
  bot_owner: { label: "Crawler owner", definition: "Who runs the crawler: openai, anthropic, perplexity, google, ..." },
  bot_purpose: { label: "Crawler purpose", definition: "user_fetch: a person asked the assistant a moment ago; search: indexing for answers; training: collecting data to train models." },
  bot_verified: { label: "Crawler verified", definition: "verified: the address is in the owner's published ranges; unverified: it is not, so the name may be borrowed; unknown: the owner publishes no ranges." },
  bot_sender: { label: "Crawler sender", definition: "What sent the hit to us: cloudflare, wordpress, next or other." },
  status_class: { label: "Response class", definition: "How the site answered the crawler: 2xx, 3xx, 4xx, 5xx, or unknown when the sender didn't say." },
  mcp_tool: { label: "Tool", definition: "The MCP tool that was called, by its name on your server." },
  mcp_client: { label: "MCP client", definition: "The app that called, as it named itself (claude-ai, cursor, ...); (unknown) when it didn't say." },
  mcp_server: { label: "MCP server", definition: "Which of your MCP servers answered, by the name given to the SDK." },
  mcp_error_kind: { label: "Call error", definition: "tool_error (the tool answered with an error, threw or got arguments its schema refused; on 1.x of the MCP SDK an unknown tool too), protocol_error (the call was refused with a JSON-RPC error: an unknown tool on 2.x) or exception (any other failure of the call); empty when the call worked." },
  mcp_release: { label: "MCP server version", definition: "The server version given to the SDK; empty when none was." },
};

/** Date dimensions are the same expression on every table that has a `day`. */
const dateDims = { day: "day", week: "toMonday(day)", month: "toStartOfMonth(day)", weekday: "toDayOfWeek(day)" } as const;

/** The spec's cohort's members, at the moment it was last computed (`ck`, `cat` are bound by the compiler). */
export const IN_COHORT = "(SELECT person_id FROM cohort_people WHERE project_id = {project:String} AND cohort_key = {ck:String} AND computed_at = {cat:DateTime})";
const ZERO_UUID = "toUUID('00000000-0000-0000-0000-000000000000')";
/** A visitor: the person when known, else the day's hash. */
const VISITOR = `if(person_id != ${ZERO_UUID}, toString(person_id), toString(visitor_id))`;

/** The dimensions that answer from `places`: visits by region and city. */
export const PLACE_DIMS = ["region", "city"] as const;
export const isPlace = (d: string) => (PLACE_DIMS as readonly string[]).includes(d);
/** ", <country>", or nothing when the country is unknown. */
const cc = "if(country = '', '', concat(', ', country))";
/**
 * The place labels, one definition for every table that has places (`sessions`, `places`) and the funnels: a region is
 * "<region>, <country>"; a city is "<city>, <region>, <country>" (two Portlands in one country are two places), or
 * "<city>, <country>" when the region is empty or the city's own name ("Lviv, UA"); no place is "(not set)".
 */
export const PLACE_LABELS = {
  region: `if(region = '', '(not set)', concat(region, ${cc}))`,
  city: `if(city = '', '(not set)', concat(city, if(region = '' OR region = city, '', concat(', ', region)), ${cc}))`,
} as const;

export const TABLES: Record<TableKey, Table> = {
  pages: {
    key: "pages", from: "r_pages_daily",
    dims: { ...dateDims, hostname: "hostname", route: "route", path: "path", device: "device", channel: "channel", country: "country" },
  },
  acquisition: {
    key: "acquisition", from: "r_acquisition_daily",
    dims: {
      ...dateDims, channel: "channel", ai_source: "ai_source", referrer_host: "referrer_host", utm_source: "utm_source",
      utm_medium: "utm_medium", utm_campaign: "utm_campaign", utm_term: "utm_term", landing_route: "landing_route",
      device: "device", country: "country",
    },
    note: "Conversions are credited to the visit they happened in (visit attribution).",
  },
  conversions: {
    key: "conversions", from: "r_conversions_daily",
    dims: {
      ...dateDims, conversion: "conversion", channel: "channel", ai_source: "ai_source", referrer_host: "referrer_host",
      utm_source: "utm_source", utm_medium: "utm_medium", utm_campaign: "utm_campaign",
      utm_term: "utm_term", landing_route: "landing_route", device: "device", country: "country", currency: "currency",
    },
    note: "Conversions are credited to the visit they happened in (visit attribution).",
  },
  forms: { key: "forms", from: "r_forms_daily", dims: { ...dateDims, form: "form_id", field: "field", route: "route", device: "device" } },
  vitals: { key: "vitals", from: "r_vitals_daily", dims: { ...dateDims, route: "route", device: "device" } },
  errors: { key: "errors", from: "r_errors_daily", dims: { ...dateDims, route: "route", error_kind: "kind" } },
  events: { key: "events", from: "r_events_daily", dims: { ...dateDims, event_type: "type", event_name: "name", route: "route", device: "device" } },
  sessions: {
    key: "sessions", from: "sessions",
    dims: {
      ...dateDims, hostname: "hostname", channel: "channel", ai_source: "ai_source", referrer_host: "referrer_host",
      utm_source: "utm_source", utm_medium: "utm_medium", utm_campaign: "utm_campaign", utm_term: "utm_term",
      landing_route: "finalizeAggregation(entry_route)", device: "device", browser: "browser", os: "os", country: "country",
      platform: "platform", release: "release", os_version: "os_version", device_model: "device_model", ...PLACE_LABELS,
      in_cohort: `if(person_id IN ${IN_COHORT}, 'in cohort', 'not in cohort')`,
    },
    note: "Visitors are counted per day: before consent the visitor code changes daily, so the same person on two days counts twice.",
  },
  ads: {
    key: "ads", from: "src_ads_daily FINAL",
    dims: { ...dateDims, ad_source: "source", campaign: "campaign_name", ad_group: "ad_group_name", keyword: "keyword_text", currency: "currency" },
    note: "Ad days are the ad account's own days.",
  },
  search: {
    key: "search", from: "src_search_daily FINAL",
    dims: { ...dateDims, search_query: "query", search_page: "page", device: "device", country: "country" },
    note: "Search Console days are Google's days (Pacific time), and the newest two or three days are incomplete. country is Search Console's three-letter ISO code (USA, DEU), not GA4's two letters.",
    history: "gsc",
  },
  bing: {
    key: "bing", from: "src_bing_daily FINAL",
    dims: { ...dateDims, search_query: "query", search_page: "page" },
    note: "Bing Webmaster Tools' points are weekly, not daily; a row is a query (page empty) or a page (query empty), so sum one or the other.",
  },
  analytics: {
    key: "analytics", from: "src_analytics_daily FINAL",
    dims: { ...dateDims, source_medium: "source_medium", campaign: "campaign" },
    note: "Google Analytics 4's own counts, in its property's days; they differ from the tag's: GA4 counts by its own rules.",
    history: "ga4",
  },
  analytics_pages: {
    key: "analytics_pages", from: "src_analytics_pages_daily FINAL",
    dims: { ...dateDims, ga4_page: "page_path" },
    note: "Google Analytics 4's own counts, in its property's days; pages are paths summed over every host of the property.",
    history: "ga4",
  },
  analytics_geo: {
    key: "analytics_geo", from: "src_analytics_geo_daily FINAL",
    dims: { ...dateDims, country: "country", device: "device" },
    note: "Google Analytics 4's own counts, in its property's days: country and device are GA4's (two-letter ISO country codes, US, DE; desktop, mobile, tablet), not the tag's, and Search Console's countries have three letters (USA).",
    history: "ga4",
  },
  crawls: {
    key: "crawls", from: "r_crawls_daily",
    dims: { ...dateDims, bot_name: "bot_name", bot_owner: "bot_owner", bot_purpose: "bot_purpose", bot_verified: "bot_verified", bot_sender: "bot_sender", status_class: "status_class", ai_source: "ai_source", route: "route" },
    note: "Only sites with a crawler sender send these; verified means the IP is in the bot owner's published ranges.",
  },
  // by region and city with a metric the visits table can't give (page views, bounces, conversions): one row per visit
  // and day, read from raw events (the rollups don't carry places), and one per day for each server's conversions;
  // the builder writes the FROM
  places: {
    key: "places", from: "events",
    dims: { ...dateDims, ...PLACE_LABELS, country: "country", device: "device", channel: "channel", currency: "currency" },
    note: "Visitors are counted per day: before consent the visitor code changes daily, so the same person on two days counts twice.",
  },
  revenue: {
    key: "revenue", from: "src_revenue FINAL",
    dims: { ...dateDims, revenue_kind: "kind", currency: "currency", landing_route: "landing_route", utm_source: "utm_source", utm_campaign: "utm_campaign", channel: "channel",
      visit: "if(session_id != 0, 'tied to a visit', 'not tied')",
      // with attribution only (spec.ts): the credited visit's, from attributedFrom (attribution.ts)
      attributed_channel: "attributed_channel", ad_source: "ad_source", ad_campaign: "ad_campaign", ad_account: "ad_account" },
    note: "Shopify orders carry the channel Shopify recorded for the buyer's last visit (online-store orders only), and the visit the tag put on the cart (`visit`); Stripe and Odoo rows have neither.",
  },  mcp: {
    key: "mcp", from: "mcp_tool_calls FINAL",
    dims: { ...dateDims, mcp_tool: "tool", mcp_client: "if(client = '', '(unknown)', client)", mcp_server: "server",
      mcp_error_kind: "error_kind", mcp_release: "server_version" },
    note: "MCP tool calls, from MCP servers that run @nextanalytica/mcp-analytics. The client is what the client said about itself, (unknown) when it didn't; sessions are approximate.",
  },
};

const m = (key: string, label: string, unit: Unit, better: Metric["better"], table: TableKey, aggs: Metric["aggs"], formula: string, definition: string, extra: Partial<Metric> = {}): Metric =>
  ({ key, label, unit, better, table, aggs, formula, definition, ...extra });

export const METRICS: Metric[] = [
  // traffic
  m("visitors", "Visitors", "count", "up", "sessions", { v: ["uniqExact", VISITOR] }, "v", "Distinct visitors in the period: people we know, plus one per day for visitors who haven't consented.", { place: { aggs: { v: ["uniqExactVisits", VISITOR] }, formula: "v" } }),
  m("visits", "Visits", "count", "up", "sessions", { s: ["uniqExact", "session_id"] }, "s", "Visits (sessions): a visit ends after 30 minutes without activity.", { place: { aggs: { s: ["uniqExactVisits", "session_id"] }, formula: "s" } }),
  m("pageviews", "Page views", "count", "up", "pages", { p: ["sum", "pageviews"] }, "p", "Pages opened, including single-page navigation.", { place: { aggs: { p: ["sum", "pageviews"] }, formula: "p" } }),
  m("bounce_rate", "Bounce rate", "ratio", "down", "pages", { b: ["sum", "bounces"], e: ["sum", "entries"] }, "b / nullIf(e, 0)", "Share of visits that started on a page and saw only that page.", { place: { aggs: { b: ["sum", "bounced"], e: ["sum", "viewed"] }, formula: "b / nullIf(e, 0)" } }),
  m("entries", "Entries", "count", "none", "pages", { e: ["sum", "entries"] }, "e", "Visits that started on the page."),
  m("exits", "Exits", "count", "none", "pages", { x: ["sum", "exits"] }, "x", "Visits that ended on the page."),
  m("exit_rate", "Exit rate", "ratio", "down", "pages", { x: ["sum", "exits"], p: ["sum", "pageviews"] }, "x / nullIf(p, 0)", "Exits divided by page views of the page."),
  m("scroll_depth", "Scroll depth", "ratio", "up", "pages", { s: ["sum", "scroll_sum"], n: ["sum", "scroll_n"] }, "s / nullIf(n, 0) / 100", "Average deepest point people reached on the page, 0 to 1."),
  m("avg_engaged_time", "Engaged time per visit", "ms", "up", "acquisition", { t: ["sum", "engaged_ms"], v: ["sum", "visits"] }, "t / nullIf(v, 0)", "Time the page was visible and in use, per visit."),
  m("acq_visits", "Visits (by source)", "count", "up", "acquisition", { v: ["sum", "visits"] }, "v", "Visits, from the acquisition rollup: use it with channel, campaign or landing page."),
  m("acq_bounce_rate", "Bounce rate (by source)", "ratio", "down", "acquisition", { b: ["sum", "bounces"], v: ["sum", "visits"] }, "b / nullIf(v, 0)", "Share of visits from a source that saw one page."),
  // conversions
  m("conversions", "Conversions", "count", "up", "conversions", { c: ["sumIfConv", "conversions"] }, "c", "Visits in which the given conversion happened (counted once per visit), credited to that visit's source.", { perConversion: true, place: { aggs: { c: ["sum", "converted"] }, formula: "c" } }),
  m("conversion_value", "Conversion value", "money", "up", "conversions", { c: ["sumIfConv", "value_micros"] }, "c / 1000000", "Value of the given conversions, in their original currency (break down by currency).", { perConversion: true, place: { aggs: { c: ["sum", "value_micros"] }, formula: "c / 1000000" } }),
  m("conversion_rate", "Conversion rate", "ratio", "up", "acquisition", { c: ["sumMap", "conversions[{conv}]"], v: ["sum", "visits"] }, "c / nullIf(v, 0)", "Visits with the conversion divided by all visits.", { perConversion: true, place: { aggs: { c: ["sumVisits", "converted"], v: ["sumVisits", "w"] }, formula: "c / nullIf(v, 0)" } }),
  // ads
  m("spend", "Ad spend", "money", "down", "ads", { s: ["sum", "spend_micros"] }, "s / 1000000", "Spend in the ad account's currency (break down by currency when there are several)."),
  m("impressions", "Ad impressions", "count", "up", "ads", { i: ["sum", "impressions"] }, "i", "Times the ads were shown."),
  m("clicks", "Ad clicks", "count", "up", "ads", { c: ["sum", "clicks"] }, "c", "Clicks on the ads, as the platform counts them."),
  m("ctr", "Ad click-through rate", "ratio", "up", "ads", { c: ["sum", "clicks"], i: ["sum", "impressions"] }, "c / nullIf(i, 0)", "Clicks divided by impressions."),
  m("cpc", "Cost per click", "money", "down", "ads", { s: ["sum", "spend_micros"], c: ["sum", "clicks"] }, "s / 1000000 / nullIf(c, 0)", "Spend divided by clicks."),
  // search
  m("ga4_sessions", "GA4 sessions", "count", "up", "analytics", { s: ["sum", "sessions"] }, "s", "Sessions as Google Analytics 4 counts them, from the connected property."),
  m("ga4_key_events", "GA4 key events", "count", "up", "analytics", { k: ["sum", "key_events"] }, "k", "Key events (GA4's conversions) from the connected property."),
  m("ga4_pageviews", "GA4 page views", "count", "up", "analytics_pages", { p: ["sum", "pageviews"] }, "p", "Page views (screenPageViews) as Google Analytics 4 counts them; break down by ga4_page."),
  m("ga4_entries", "GA4 entries", "count", "none", "analytics_pages", { e: ["sum", "entries"] }, "e", "Sessions that started on the page (GA4's landing page sessions); break down by ga4_page."),
  m("ga4_geo_sessions", "GA4 sessions (by country and device)", "count", "up", "analytics_geo", { s: ["sum", "sessions"] }, "s", "Sessions as Google Analytics 4 counts them, by GA4's country and device; use ga4_sessions for source / medium and campaign."),
  m("ga4_geo_key_events", "GA4 key events (by country and device)", "count", "up", "analytics_geo", { k: ["sum", "key_events"] }, "k", "Key events (GA4's conversions), by GA4's country and device."),
  m("search_clicks", "Search clicks", "count", "up", "search", { c: ["sum", "clicks"] }, "c", "Clicks from Google Search to the site."),
  m("search_impressions", "Search impressions", "count", "up", "search", { i: ["sum", "impressions"] }, "i", "Times the site appeared in Google results."),
  m("search_ctr", "Search click-through rate", "ratio", "up", "search", { c: ["sum", "clicks"], i: ["sum", "impressions"] }, "c / nullIf(i, 0)", "Search clicks divided by impressions."),
  m("search_position", "Average position", "score", "down", "search", { w: ["sum", "position_weighted"], i: ["sum", "impressions"] }, "w / nullIf(i, 0)", "Average rank in Google results, weighted by impressions; 1 is the top."),
  m("bing_clicks", "Bing clicks", "count", "up", "bing", { c: ["sum", "clicks"] }, "c", "Clicks from Bing search to the site, by query or by page (Bing Webmaster Tools, weekly)."),
  m("bing_impressions", "Bing impressions", "count", "up", "bing", { i: ["sum", "impressions"] }, "i", "Times the site appeared in Bing results, by query or by page (weekly)."),
  m("bing_position", "Bing average position", "score", "down", "bing", { w: ["sum", "position_weighted"], i: ["sum", "impressions"] }, "w / nullIf(i, 0)", "Average rank in Bing results, weighted by impressions; 1 is the top."),
  // money
  m("revenue", "Revenue", "money", "up", "revenue", { r: ["sumIfPaid", "amount_micros"] }, "r / 1000000", "Payments, orders and won deals, in their original currency (break down by currency)."),
  m("leads", "Leads", "count", "up", "revenue", { n: ["sumIfKind:lead", "1"] }, "n", "Leads and opportunities created in the CRM (Odoo), by the UTM source and campaign the CRM recorded."),
  m("deals_won", "Deals won", "count", "up", "revenue", { n: ["sumIfDeal:won", "1"] }, "n", "Opportunities marked won in the CRM (Odoo), on the day they closed."),
  m("deals_lost", "Deals lost", "count", "down", "revenue", { n: ["sumIfDeal:lost", "1"] }, "n", "Opportunities marked lost in the CRM (Odoo), on the day they closed."),
  m("pipeline_value", "New pipeline", "money", "up", "revenue", { r: ["sumIfKind:lead", "amount_micros"] }, "r / 1000000", "Expected revenue of the leads created, in their own currency (break down by currency); not money received."),
  m("refunds", "Refunds", "money", "down", "revenue", { r: ["sumIfRefund", "amount_micros"] }, "r / 1000000", "Refunds, in their original currency."),
  // speed
  ...(["lcp", "inp", "fcp", "ttfb", "cls"] as const).map(v =>
    m(`${v}_p75`, `${v.toUpperCase()} p75`, v === "cls" ? "score" : "ms", "down", "vitals", { q: ["quantile75", v] }, "q",
      `The 75th percentile of ${v.toUpperCase()} across page views: three in four were this fast or faster.`)),
  m("vital_samples", "Speed samples", "count", "none", "vitals", { s: ["sum", "samples"] }, "s", "Page views that reported Web Vitals."),
  // quality
  m("errors", "Script errors", "count", "down", "errors", { c: ["sumIfKind:script_error", "count"] }, "c", "Uncaught script errors."),
  m("not_found_views", "Not-found views", "count", "down", "errors", { c: ["sumIfKind:not_found", "count"] }, "c", "Page views that answered 404, where the browser tells us."),
  m("form_starts", "Form starts", "count", "up", "forms", { s: ["sum", "starts"] }, "s", "Forms people started to fill in."),
  m("form_submits", "Form submits", "count", "up", "forms", { s: ["sum", "submits"] }, "s", "Forms sent."),
  m("form_completion", "Form completion", "ratio", "up", "forms", { s: ["sum", "submits"], t: ["sum", "starts"] }, "s / nullIf(t, 0)", "Submits divided by starts."),
  m("field_drop_off", "Field drop-off", "count", "down", "forms", { a: ["sum", "abandoned"] }, "a", "People who left the form at this field (break down by field)."),
  // crawls
  m("crawl_hits", "AI crawler hits", "count", "none", "crawls", { h: ["sum", "hits"] }, "h", "Requests by AI crawlers, from the sites' own servers."),
  m("crawl_routes", "Pages read by AI crawlers", "count", "none", "crawls", { r: ["uniqExact", "route"] }, "r", "Distinct pages AI crawlers read."),
  // mcp
  m("mcp_calls", "MCP tool calls", "count", "none", "mcp", { c: ["sum", "1"] }, "c", "Tool calls your MCP server answered, failed ones included."),
  m("mcp_failed", "Failed MCP calls", "count", "down", "mcp", { f: ["sum", "ok = 0"] }, "f", "Tool calls that failed: the tool answered with an error, the call was refused with a JSON-RPC error, or it failed in any other way."),
  m("mcp_error_rate", "MCP error rate", "ratio", "down", "mcp", { f: ["sum", "ok = 0"], c: ["sum", "1"] }, "f / nullIf(c, 0)", "Failed tool calls divided by all tool calls."),
  m("mcp_duration_p75", "MCP call time (p75)", "ms", "down", "mcp", { d: ["quantile75Raw", "duration_ms"] }, "d", "How long a tool call took, at the 75th percentile, measured on your server."),
  m("mcp_sessions", "MCP sessions", "count", "none", "mcp", { s: ["uniqExact", "nullIf(session_id, '')"] }, "s", "Distinct MCP sessions: the transport's session, else the trace, else calls from one client with less than 30 minutes between them."),
  // events
  m("event_count", "Events", "count", "none", "events", { c: ["sum", "count"] }, "c", "Events of any type (break down by event type or name)."),
];

export const METRIC_BY_KEY = new Map(METRICS.map(x => [x.key, x]));

/** The metrics that answer by region and city, as an agent asks them (`conversions[conversion]`), visits first. */
export const placeMetrics = () => ["visits", "visitors", "pageviews", "bounce_rate", "conversions", "conversion_rate", "conversion_value"]
  .map(k => METRIC_BY_KEY.get(k)!).filter(x => x.place).map(x => (x.perConversion ? `${x.key}[conversion]` : x.key));

/**
 * Ratios across sources (BACKLOG E8.8): asked by name in `query`, computed from their parts after each is read in the
 * project's currency, on the days both cover. Only date dimensions are shared by ads, revenue and conversions.
 */
export const DERIVED: Record<string, { label: string; unit: "ratio" | "money"; better: "up" | "down"; definition: string; parts: (conv?: string) => [string, string] }> = {
  roas: { label: "Return on ad spend", unit: "ratio", better: "up", definition: "Revenue divided by ad spend, both in the project's currency (2 means 2 back for each 1 spent).", parts: () => ["revenue", "spend"] },
  cost_per_conversion: { label: "Cost per conversion", unit: "money", better: "down", definition: "Ad spend divided by the given conversions on the site, in the project's currency.", parts: c => ["spend", `conversions[${c}]`] },
};

/** ROAS's dimensions (roas.ts): where attributed revenue and ad spend meet. */
export const AD_DIMS = ["ad_source", "ad_account", "ad_campaign", "ad_set", "ad"] as const;
/** Metrics answered only with attribution by AD_DIMS (roas.ts), beside roas, revenue, spend, impressions and clicks. */
export const AD_METRICS: Record<string, { label: string; unit: Unit; better: Metric["better"]; definition: string }> = {
  orders: { label: "Attributed orders", unit: "count", better: "up", definition: "Orders whose revenue is credited to the row, in whole or in part, each counted once: the sample its ROAS stands on." },
  cost_per_order: { label: "Cost per attributed order", unit: "money", better: "down", definition: "Ad spend divided by attributed orders, in the project's currency; empty with no orders." },
  platform_purchases: { label: "Platform purchases", unit: "count", better: "up", definition: "Purchases as the ad platform counts them, by its own attribution: Meta's purchases, Google Ads' conversions." },
  platform_roas: { label: "Platform ROAS", unit: "ratio", better: "up", definition: "The platform's purchase value divided by ad spend, both in the project's currency: what the platform claims, to set beside roas." },
  days_with_spend: { label: "Days with spend", unit: "count", better: "none", definition: "Days of the period with ad spend." },
  days_since_spend: { label: "Days since spend", unit: "count", better: "none", definition: "Days from the period's last day with ad spend to today (0 when it spent today); empty with none." },
};
/** Every metric ROAS by AD_DIMS answers. */
export const AD_ROAS_METRICS = ["roas", "revenue", "spend", "orders", "cost_per_order", "impressions", "clicks", "platform_purchases", "platform_roas", "days_with_spend", "days_since_spend"];

/** Channels, in the order their rules are tried at ingest (§7.6). */
export const CHANNELS = [
  "Paid search", "Paid social", "AI assistants", "Organic search", "Organic social", "Email", "Referral", "Display", "Affiliates", "Direct", "Other",
] as const;

/** What `describe_data` hands the agent about metrics and dimensions. */
export function describeCatalog() {
  return {
    metrics: [...METRICS.map(x => ({
      key: x.perConversion ? `${x.key}[conversion]` : x.key, label: x.label, unit: x.unit, better: x.better,
      definition: x.definition, dimensions: [...new Set([...Object.keys(TABLES[x.table].dims), ...(x.place ? PLACE_DIMS : [])])], note: TABLES[x.table].note,
    })), ...Object.entries(DERIVED).map(([key, d]) => ({
      key: key === "cost_per_conversion" ? `${key}[conversion]` : key, label: d.label, unit: d.unit, better: d.better, definition: d.definition,
      dimensions: ["day", "week", "month", "weekday", ...(key === "roas" ? AD_DIMS : [])], note: "Computed from its parts, each in the project's currency.",
    })), ...Object.entries(AD_METRICS).map(([key, d]) => ({ key, ...d, dimensions: [...AD_DIMS], note: "With attribution, by ad_source, ad_account, ad_campaign, ad_set or ad only." }))],
    dimensions: Object.entries(DIMENSIONS).map(([key, d]) => ({ key, ...d })),
    channels: [...CHANNELS],
  };
}
