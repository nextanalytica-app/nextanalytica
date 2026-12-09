-- The analytics storage. One file for the Go ingest and the API, statements separated by lines holding only ';'. The API owns it: on start it creates what's missing and
-- converts a version-1 `events` table (renamed to `events_v1`, its rows copied in); the ingest creates tables only in an
-- empty database and waits while it finds version 1 or a table that lacks a column below.
--
-- The CREATE statements are the whole current shape: write a new column or skip index into its table here, and
-- a view's new query into its view, nothing else. The API's start brings an older database to this shape: it adds every
-- column and index a table lacks (where this file puts it), and moves a view whose query differs to this file's query
-- in one step (ALTER … MODIFY QUERY: no event is missed or counted twice). What it can't do by itself (a column's type,
-- codec, TTL or default changed, a column or table removed, a key or engine changed) needs its own statement and
-- decision. schema-history/ holds an older shape, the one the ingest's integration test waits on
-- (schema_integration_test.go).
--
-- Raw events: one row per event, every unit as its own column. The project leads the sort key, then the day and the
-- session, so a session's events sit together (sessions, funnels and paths read them in one range) and repeat each
-- other's values (they compress to little). Ids are 64-bit hashes of the tracker's ids. Batches are deduplicated by
-- the ingest's insert token, so the table is a plain MergeTree and reads need no FINAL.
CREATE TABLE IF NOT EXISTS events (
  project_id LowCardinality(String),
  ts DateTime64(3, 'UTC') CODEC(Delta(8), ZSTD(1)),
  received_at DateTime64(3, 'UTC') CODEC(Delta(8), ZSTD(1)),
  type LowCardinality(String),
  event_name LowCardinality(String),
  session_id UInt64 CODEC(ZSTD(1)),
  visitor_id UInt64 CODEC(ZSTD(1)),
  session_start DateTime64(3, 'UTC') CODEC(Delta(8), ZSTD(1)),
  seq UInt16 CODEC(T64, ZSTD(1)),
  pageview_id UInt64 CODEC(ZSTD(1)),
  session_number UInt32 CODEC(T64, ZSTD(1)),
  first_seen Date CODEC(Delta(2), ZSTD(1)),
  user_id UInt64 CODEC(ZSTD(1)),
  user_props Map(LowCardinality(String), String) CODEC(ZSTD(3)),
  group_id String CODEC(ZSTD(3)),
  group_type LowCardinality(String),
  host LowCardinality(String),
  path LowCardinality(String),
  page_title LowCardinality(String),
  page_status UInt16 CODEC(T64, ZSTD(1)),
  landing_path LowCardinality(String),
  referrer String CODEC(ZSTD(3)),
  referrer_host LowCardinality(String),
  channel LowCardinality(String),
  source LowCardinality(String),
  medium LowCardinality(String),
  utm_campaign LowCardinality(String),
  utm_content LowCardinality(String),
  utm_term LowCardinality(String),
  utm_id LowCardinality(String),
  click_id LowCardinality(String),
  assistant LowCardinality(String),
  device LowCardinality(String),
  device_brand LowCardinality(String),
  browser LowCardinality(String),
  browser_version LowCardinality(String),
  os LowCardinality(String),
  os_version LowCardinality(String),
  screen_w UInt16 CODEC(T64, ZSTD(1)),
  screen_h UInt16 CODEC(T64, ZSTD(1)),
  viewport_w UInt16 CODEC(T64, ZSTD(1)),
  language LowCardinality(String),
  timezone LowCardinality(String),
  country LowCardinality(String),
  region LowCardinality(String) TTL toDateTime(ts) + INTERVAL 13 MONTH,
  city LowCardinality(String) TTL toDateTime(ts) + INTERVAL 13 MONTH,
  lat Float32 CODEC(ZSTD(1)) TTL toDateTime(ts) + INTERVAL 13 MONTH,
  lon Float32 CODEC(ZSTD(1)) TTL toDateTime(ts) + INTERVAL 13 MONTH,
  -- The owner's IP rule: never the full address. The edge stores it cut (IPv4 a.b.c.0, IPv6 /48) for bot and
  -- abuse checks only, gone after 30 days; and a daily-rotating salted hash for counting visitors without cookies.
  ip_trunc IPv6 CODEC(ZSTD(1)) TTL toDateTime(ts) + INTERVAL 30 DAY,
  day_hash UInt64 CODEC(ZSTD(1)),
  company LowCardinality(String),
  element String CODEC(ZSTD(3)),
  el_selector LowCardinality(String),
  el_href LowCardinality(String),
  x UInt16 CODEC(T64, ZSTD(1)),
  y UInt16 CODEC(T64, ZSTD(1)),
  frustration LowCardinality(String),
  depth UInt8,
  max_depth UInt8,
  engaged_ms UInt32 CODEC(T64, ZSTD(1)),
  target_host LowCardinality(String),
  target_path String CODEC(ZSTD(3)),
  file_ext LowCardinality(String),
  search_query String CODEC(ZSTD(3)) TTL toDateTime(ts) + INTERVAL 13 MONTH,
  search_results UInt16,
  error String CODEC(ZSTD(3)),
  error_source LowCardinality(String),
  status UInt16,
  lcp_ms UInt32 CODEC(T64, ZSTD(1)),
  inp_ms UInt32 CODEC(T64, ZSTD(1)),
  cls Float32 CODEC(ZSTD(1)),
  fcp_ms UInt32 CODEC(T64, ZSTD(1)),
  ttfb_ms UInt32 CODEC(T64, ZSTD(1)),
  nav_type LowCardinality(String),
  goal LowCardinality(String),
  goal_value Decimal(18, 4) CODEC(ZSTD(1)),
  currency LowCardinality(String),
  props Map(LowCardinality(String), String) CODEC(ZSTD(3)),
  transaction_id String CODEC(ZSTD(3)),
  revenue Decimal(18, 4) CODEC(ZSTD(1)),
  tax Decimal(18, 4) CODEC(ZSTD(1)),
  shipping Decimal(18, 4) CODEC(ZSTD(1)),
  coupon LowCardinality(String),
  items Nested(id String, name String, brand LowCardinality(String), category LowCardinality(String), variant String, price Decimal(18, 4), quantity UInt32),
  video_title LowCardinality(String),
  video_url String CODEC(ZSTD(3)),
  video_percent UInt8,
  form_id LowCardinality(String),
  form_fields Array(LowCardinality(String)),
  exp_id LowCardinality(String),
  exp_variant LowCardinality(String),
  consent LowCardinality(String),
  is_bot UInt8,
  bot_name LowCardinality(String),
  -- Why the edge called it a bot (crawler, automation, datacenter, no_ua), kept on every event of the visit with
  -- its source, medium, campaign and click id kind, so automated paid clicks can be counted later; bots stay out of
  -- the rollups.
  bot_reason LowCardinality(String),
  -- The page's version and its catalog, blocks in view, hesitation, the visit's conditions; and
  -- The probability of the variant a visitor was shown.
  layout_hash UInt64 CODEC(ZSTD(1)),
  page_model String CODEC(ZSTD(3)) TTL toDateTime(ts) + INTERVAL 30 DAY,
  blocks Nested(id LowCardinality(String), ms UInt32, share UInt8),
  fields Nested(name LowCardinality(String), ms UInt32, corrections UInt16, empty UInt8),
  abandon_field LowCardinality(String),
  copy_kind LowCardinality(String),
  hover_ms UInt32 CODEC(T64, ZSTD(1)),
  away_count UInt16,
  away_ms UInt32 CODEC(T64, ZSTD(1)),
  scroll_reversals UInt16,
  first_action_ms UInt32 CODEC(T64, ZSTD(1)),
  net_type LowCardinality(String),
  net_downlink Float32 CODEC(ZSTD(1)),
  net_rtt UInt16,
  save_data UInt8,
  load_ms UInt32 CODEC(T64, ZSTD(1)),
  exp_prob Float32,
  -- A recording chunk of this page view was stored (its number and size); the chunk is in object storage.
  rec_seq UInt16,
  rec_bytes UInt32,
  tracker_version LowCardinality(String),
  -- Over the plan's events the edge keeps 1 visitor in N; each kept row says N (it stands for N rows).
  -- 1 for every row kept in full, older rows included.
  sample_rate UInt8 DEFAULT 1,
  -- 1 when the batch's page hid its origin (`Origin: null`, no referer), so the edge couldn't check it came from
  -- the project's own pages. Kept for the project's numbers; never counted as the tracker being heard. 0 for older rows.
  origin_null UInt8,
  -- Skip indexes, measured on a million events: a person's rows by their visitor or signed-in id (erasure, their
  -- recordings) read 1–2 granules of a project's 26. A page's path and an event's type were measured too and left out (26
  -- of 26: they are in every granule). New parts get them as they're written; the API fills older parts once.
  INDEX ix_visitor visitor_id TYPE bloom_filter(0.01) GRANULARITY 1,
  INDEX ix_user user_id TYPE bloom_filter(0.01) GRANULARITY 1,
  -- "which days were sampled" reads only the granules that hold sampled rows (almost always none).
  INDEX ix_sampled sample_rate TYPE minmax GRANULARITY 1
) ENGINE = MergeTree
PARTITION BY toYYYYMM(ts)
ORDER BY (project_id, toDate(ts), session_id, ts)
TTL toDateTime(ts) + INTERVAL 25 MONTH
SETTINGS non_replicated_deduplication_window = 1000
;
-- One row per visit, kept up to date as its events arrive (partial rows merge). The session's attributes are on every
-- event; `max` keeps the non-empty value when a visit's partial rows merge. The exit page is the last page
-- view's. Bots are left out.
CREATE TABLE IF NOT EXISTS sessions (
  project_id LowCardinality(String),
  day Date,
  session_id UInt64,
  visitor_id SimpleAggregateFunction(max, UInt64),
  start SimpleAggregateFunction(min, DateTime64(3, 'UTC')),
  end SimpleAggregateFunction(max, DateTime64(3, 'UTC')),
  pageviews SimpleAggregateFunction(sum, UInt64),
  events SimpleAggregateFunction(sum, UInt64),
  engaged_ms SimpleAggregateFunction(sum, UInt64),
  max_depth SimpleAggregateFunction(max, UInt8),
  goals SimpleAggregateFunction(sum, UInt64),
  goal_value SimpleAggregateFunction(sum, Decimal(38, 4)),
  revenue SimpleAggregateFunction(sum, Decimal(38, 4)),
  session_number SimpleAggregateFunction(max, UInt32),
  first_seen SimpleAggregateFunction(max, Date),
  user_id SimpleAggregateFunction(max, UInt64),
  landing SimpleAggregateFunction(max, LowCardinality(String)),
  exit AggregateFunction(argMax, LowCardinality(String), DateTime64(3, 'UTC')),
  host SimpleAggregateFunction(max, LowCardinality(String)),
  channel SimpleAggregateFunction(max, LowCardinality(String)),
  source SimpleAggregateFunction(max, LowCardinality(String)),
  medium SimpleAggregateFunction(max, LowCardinality(String)),
  referrer_host SimpleAggregateFunction(max, LowCardinality(String)),
  utm_campaign SimpleAggregateFunction(max, LowCardinality(String)),
  click_id SimpleAggregateFunction(max, LowCardinality(String)),
  device SimpleAggregateFunction(max, LowCardinality(String)),
  browser SimpleAggregateFunction(max, LowCardinality(String)),
  os SimpleAggregateFunction(max, LowCardinality(String)),
  language SimpleAggregateFunction(max, LowCardinality(String)),
  country SimpleAggregateFunction(max, LowCardinality(String)),
  -- The place below the country goes after 13 months, as on the events; the visit itself stays 25.
  region SimpleAggregateFunction(max, LowCardinality(String)) TTL day + INTERVAL 13 MONTH,
  city SimpleAggregateFunction(max, LowCardinality(String)) TTL day + INTERVAL 13 MONTH,
  assistant SimpleAggregateFunction(max, LowCardinality(String)),
  exp_id SimpleAggregateFunction(max, LowCardinality(String)),
  exp_variant SimpleAggregateFunction(max, LowCardinality(String)),
  -- The visit's weight, its rows' `sample_rate` (N when the edge kept 1 visitor in N, 1 otherwise). A visit
  -- rolled up before the column was added reads 0, and the reads count it as 1.
  weight SimpleAggregateFunction(max, UInt8),
  INDEX ix_visitor visitor_id TYPE bloom_filter(0.01) GRANULARITY 1
) ENGINE = AggregatingMergeTree
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, day, session_id)
TTL day + INTERVAL 25 MONTH
SETTINGS non_replicated_deduplication_window = 1000
;
CREATE MATERIALIZED VIEW IF NOT EXISTS sessions_mv TO sessions AS
SELECT project_id, toDate(if(session_start = 0, ts, session_start)) AS day, session_id, max(visitor_id) AS visitor_id, min(ts) AS start, max(ts) AS end,
  countIf(type = 'pageview') AS pageviews, count() AS events, sum(engaged_ms) AS engaged_ms, max(greatest(max_depth, depth)) AS max_depth,
  countIf(type = 'goal') AS goals, sum(goal_value) AS goal_value, sum(revenue) AS revenue, max(session_number) AS session_number,
  max(first_seen) AS first_seen, max(user_id) AS user_id, max(landing_path) AS landing,
  argMaxStateIf(path, ts, type = 'pageview') AS exit, max(host) AS host, max(channel) AS channel,
  max(source) AS source, max(medium) AS medium, max(referrer_host) AS referrer_host,
  max(utm_campaign) AS utm_campaign, max(click_id) AS click_id, max(device) AS device,
  max(browser) AS browser, max(os) AS os, max(language) AS language,
  max(country) AS country, max(region) AS region, max(city) AS city,
  max(assistant) AS assistant, max(exp_id) AS exp_id, max(exp_variant) AS exp_variant, max(sample_rate) AS weight
FROM events WHERE is_bot = 0
GROUP BY project_id, day, session_id
;
-- Daily totals by every report dimension: one row per project, day, dimension and key, counts only (they add up across
-- days and keys). For a dimension of the session (channel, source, country, device, landing page…), `entries` is the
-- number of sessions that began with it; unique visitors come from `sessions`. No HyperLogLog states here: measured,
-- they made this table larger than the raw events. Each row counts at its weight (`sample_rate`), so a
-- sampled day adds up to an estimate of the whole day.
CREATE TABLE IF NOT EXISTS daily (
  project_id LowCardinality(String),
  day Date,
  dim LowCardinality(String),
  key String,
  pageviews SimpleAggregateFunction(sum, UInt64),
  entries SimpleAggregateFunction(sum, UInt64),
  events SimpleAggregateFunction(sum, UInt64),
  goals SimpleAggregateFunction(sum, UInt64),
  goal_value SimpleAggregateFunction(sum, Decimal(38, 4)),
  revenue SimpleAggregateFunction(sum, Decimal(38, 4)),
  engaged_ms SimpleAggregateFunction(sum, UInt64)
) ENGINE = AggregatingMergeTree
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, dim, key, day)
TTL day + INTERVAL 25 MONTH
SETTINGS non_replicated_deduplication_window = 1000
;
CREATE MATERIALIZED VIEW IF NOT EXISTS daily_mv TO daily AS
SELECT project_id, toDate(ts) AS day, d.1 AS dim, d.2 AS key,
  sumIf(sample_rate, type = 'pageview') AS pageviews, sumIf(sample_rate, type = 'pageview' AND seq = 1) AS entries, sum(sample_rate) AS events,
  sumIf(sample_rate, type = 'goal') AS goals, sum(goal_value * sample_rate) AS goal_value, sum(revenue * sample_rate) AS revenue, sum(engaged_ms * sample_rate) AS engaged_ms
FROM events
ARRAY JOIN [('all', ''), ('path', path), ('landing', landing_path), ('channel', channel), ('source', source), ('medium', medium),
  ('referrer', referrer_host), ('campaign', utm_campaign), ('country', country), ('device', device), ('browser', browser),
  ('os', os), ('device_brand', device_brand), ('language', language), ('goal', goal), ('coupon', coupon), ('event', event_name), ('experiment', if(exp_id = '', '', concat(exp_id, ':', exp_variant)))] AS d
WHERE is_bot = 0 AND (d.2 != '' OR d.1 = 'all')
GROUP BY project_id, day, dim, key
;
-- Hourly totals for today's and the last days' charts, by the few dimensions live views use; kept 90 days.
CREATE TABLE IF NOT EXISTS hourly (
  project_id LowCardinality(String),
  hour DateTime('UTC'),
  dim LowCardinality(String),
  key String,
  pageviews SimpleAggregateFunction(sum, UInt64),
  entries SimpleAggregateFunction(sum, UInt64),
  events SimpleAggregateFunction(sum, UInt64),
  goals SimpleAggregateFunction(sum, UInt64)
) ENGINE = AggregatingMergeTree
PARTITION BY toYYYYMM(hour)
ORDER BY (project_id, dim, key, hour)
TTL hour + INTERVAL 90 DAY
SETTINGS non_replicated_deduplication_window = 1000
;
CREATE MATERIALIZED VIEW IF NOT EXISTS hourly_mv TO hourly AS
SELECT project_id, toStartOfHour(ts) AS hour, d.1 AS dim, d.2 AS key,
  sumIf(sample_rate, type = 'pageview') AS pageviews, sumIf(sample_rate, type = 'pageview' AND seq = 1) AS entries, sum(sample_rate) AS events, sumIf(sample_rate, type = 'goal') AS goals
FROM events
ARRAY JOIN [('all', ''), ('path', path), ('channel', channel), ('country', country)] AS d
WHERE is_bot = 0 AND (d.2 != '' OR d.1 = 'all')
GROUP BY project_id, hour, dim, key
;
-- History imported once from Google Analytics and Search Console: daily aggregates by one dimension, never
-- events. A re-import deletes the project's rows from that source first, so plain MergeTree; the project leads the sort key.
CREATE TABLE IF NOT EXISTS history_daily (
  project_id LowCardinality(String),
  source LowCardinality(String),
  date Date,
  dim LowCardinality(String),
  key String,
  sessions UInt64,
  users UInt64,
  views UInt64,
  conversions UInt64,
  bounces UInt64,
  clicks UInt64,
  impressions UInt64,
  position Float64,
  imported_at DateTime64(3, 'UTC')
) ENGINE = MergeTree
PARTITION BY toYYYYMM(date)
ORDER BY (project_id, source, dim, date, key)
;
-- Uptime checks: one row per check of one page from one region, every minute (the uptime checker is not in v1).
CREATE TABLE IF NOT EXISTS checks (
  project_id LowCardinality(String),
  ts DateTime64(3, 'UTC'),
  region LowCardinality(String),
  path String,
  url String,
  status UInt16,
  ok UInt8,
  ms UInt32,
  dns_ms UInt32,
  connect_ms UInt32,
  tls_ms UInt32,
  ttfb_ms UInt32,
  error String,
  tls_expires DateTime('UTC') DEFAULT toDateTime(0),
  tls_issuer String
) ENGINE = MergeTree
PARTITION BY toYYYYMM(ts)
ORDER BY (project_id, ts, path)
TTL toDateTime(ts) + INTERVAL 13 MONTH
;
-- Sales from the shop and the CRM: one row per order, new contact or won deal, read again as they change (the
-- newest read wins, so ReplacingMergeTree by when it was read), tied to its first visit's channel, source and landing
-- page. Ids, times and amounts only: never a name, an email or an address. A row is one person's purchase or lead (its
-- ext_id is the shop's or the CRM's own id for it), so it is kept as long as the events it is tied to: 25 months.
CREATE TABLE IF NOT EXISTS sales (
  project_id LowCardinality(String),
  origin LowCardinality(String),
  kind LowCardinality(String),
  ext_id String,
  ts DateTime64(3, 'UTC'),
  value Float64,
  currency LowCardinality(String),
  cancelled UInt8,
  channel LowCardinality(String),
  source String,
  medium LowCardinality(String),
  campaign String,
  landing_path String,
  attribution LowCardinality(String),
  imported_at DateTime64(3, 'UTC')
) ENGINE = ReplacingMergeTree(imported_at)
ORDER BY (project_id, origin, kind, ext_id)
TTL toDateTime(ts) + INTERVAL 25 MONTH
;
-- The ingest's planned batches: each partition's offset range, written before the insert, so a replay after a
-- crash is cut the same way, gets the same token, and lands once in `events` and in the rollups.
CREATE TABLE IF NOT EXISTS ingest_batches (
  grp LowCardinality(String),
  topic LowCardinality(String),
  part Int32,
  lo Int64,
  hi Int64,
  at DateTime64(3, 'UTC')
) ENGINE = ReplacingMergeTree(at)
ORDER BY (grp, topic, part)
TTL toDateTime(at) + INTERVAL 7 DAY
;
-- Page versions: one row per project, page, version and device class. `dom` rows come from the
-- tracker's catalog (sizes, positions, colours, words counted); `render` rows from our own anonymous render of the
-- public page (the words, the text, the above-the-fold image's key in object storage). The model is
-- packages/tracker/src/page-model.ts's JSON.
CREATE TABLE IF NOT EXISTS page_versions (
  project_id LowCardinality(String),
  path String,
  layout_hash UInt64,
  device LowCardinality(String),
  source LowCardinality(String),
  seen_at DateTime64(3, 'UTC'),
  model String CODEC(ZSTD(3)),
  snapshot_key String,
  text String CODEC(ZSTD(3)),
  text_hash UInt64,
  updated DateTime64(3, 'UTC')
) ENGINE = ReplacingMergeTree(updated)
ORDER BY (project_id, path, layout_hash, device, source)
;
CREATE MATERIALIZED VIEW IF NOT EXISTS page_versions_mv TO page_versions AS
SELECT project_id, path, layout_hash, if(device = 'mobile', 'phone', 'desk') AS device, 'dom' AS source, ts AS seen_at, page_model AS model,
  '' AS snapshot_key, '' AS text, toUInt64(0) AS text_hash, received_at AS updated
FROM events WHERE type = 'page_version' AND page_model != ''
;
-- The crew's episodes: one row per agent action, from what it saw to what the numbers did after; the
-- latest version of each wins. Nothing in it names a person: who decided is a kind (person, autopilot).
CREATE TABLE IF NOT EXISTS episodes (
  project_id LowCardinality(String),
  id String,
  at DateTime64(3, 'UTC'),
  updated DateTime64(3, 'UTC'),
  worker LowCardinality(String),
  agent LowCardinality(String),
  decision_id String,
  change_id String,
  experiment_id String,
  kind LowCardinality(String),
  page String,
  page_type LowCardinality(String),
  site_type LowCardinality(String),
  layout_hash UInt64,
  context String CODEC(ZSTD(3)),
  model LowCardinality(String),
  prompt_version LowCardinality(String),
  tools Array(LowCardinality(String)),
  cost_usd Float64,
  -- An agent action's cost as integer micro-dollars, the unit the AI ledger counts in; filled from cost_usd where a
  -- writer gives only that (cost_usd stays for older readers; sums read cost_micros).
  cost_micros UInt64 DEFAULT toUInt64(round(cost_usd * 1000000)),
  tokens UInt32,
  diff String CODEC(ZSTD(3)),
  alternatives String CODEC(ZSTD(3)),
  state LowCardinality(String),
  verdict LowCardinality(String),
  reasons Array(LowCardinality(String)),
  note String CODEC(ZSTD(3)),
  edited String CODEC(ZSTD(3)),
  decided_by LowCardinality(String),
  decided_at DateTime64(3, 'UTC'),
  outcome_7d String,
  outcome_28d String,
  lift_7d Nullable(Float64),
  lift_28d Nullable(Float64),
  reward Nullable(Float64),
  reward_version LowCardinality(String),
  contributes UInt8,
  schema_version UInt8
) ENGINE = ReplacingMergeTree(updated)
ORDER BY (project_id, id)
;
-- Erasure requests: a visitor's or a signed-in person's events deleted from `events`, `sessions` and
-- every archived day that holds them. One row per request, its latest state winning; `kind` is visitor, user, or
-- session (a visit of theirs). Only the archive's rewrite reads it (the rows not yet carried into the
-- archive), so a row goes 45 days after its last change, as the erasure ledger's entries.
CREATE TABLE IF NOT EXISTS erasures (
  project_id LowCardinality(String),
  kind LowCardinality(String),
  subject UInt64,
  requested_at DateTime64(3, 'UTC'),
  events_done UInt8,
  archive_done UInt8,
  updated DateTime64(3, 'UTC')
) ENGINE = ReplacingMergeTree(updated)
ORDER BY (project_id, kind, subject)
TTL toDateTime(updated) + INTERVAL 45 DAY
;
-- The daily archive: which project's day went to object storage, as which files, how many rows.
CREATE TABLE IF NOT EXISTS archive_log (
  project_id LowCardinality(String),
  day Date,
  part LowCardinality(String),
  files Array(String),
  rows UInt64,
  schema_version UInt8,
  tracker_versions Array(LowCardinality(String)),
  contributes UInt8,
  updated DateTime64(3, 'UTC')
) ENGINE = ReplacingMergeTree(updated)
ORDER BY (project_id, part, day)
;
-- The site map: one row per project and page as code last built it, every agent's shared picture of the
-- site. Built hourly (and daily with the sitemap and the platform's page list) by the API; a read takes the newest
-- build only, so a page that left the map is gone at once and its row expires after 30 days. Titles, headings and
-- form names are the website's own words (untrusted); the owner's corrections live in the pod's `siteMap` document.
CREATE TABLE IF NOT EXISTS site_pages (
  project_id LowCardinality(String),
  path String,
  built DateTime64(3, 'UTC'),
  found_by Array(LowCardinality(String)),
  confirmed_at String,
  role LowCardinality(String),
  template String,
  template_name String,
  title String,
  h1 String,
  forms String,
  goals Array(String),
  rendered_at String,
  changed_at String,
  changed_by LowCardinality(String),
  change_ref String,
  sessions30 UInt32,
  views30 UInt32,
  entries30 UInt32,
  goals30 UInt32,
  errors30 UInt32,
  lcp_ms UInt32,
  inp_ms UInt32,
  withheld String,
  updated DateTime64(3, 'UTC')
) ENGINE = ReplacingMergeTree(updated)
ORDER BY (project_id, path)
TTL toDateTime(built) + INTERVAL 30 DAY
;
-- The AI control points: one row per model call, written by the API's meter. Counts, ids, model names,
-- enum words and keyed hashes only, never a prompt, a reply, page text, a path or a key (the allowlist in
-- packages/core/src/ai-metrics.ts; a test fails on any text column outside it). The project first, so it gets its row
-- policy like every project table. Rows are kept 13 months (the owner's call, 2026-10-26); the monthly rollup stays.
CREATE TABLE IF NOT EXISTS ai_calls (
  project_id LowCardinality(String),
  at DateTime64(3, 'UTC'),
  run_id String,
  org_id LowCardinality(String),
  agent_id LowCardinality(String),
  kind LowCardinality(String),
  step UInt16,
  started_by LowCardinality(String),
  plan LowCardinality(String),
  model_asked LowCardinality(String),
  model_served LowCardinality(String),
  fallback_reason LowCardinality(String),
  prompt_version LowCardinality(String),
  levers Array(LowCardinality(String)),
  input_tokens UInt32,
  output_tokens UInt32,
  cache_read UInt32,
  cache_write_5m UInt32,
  cache_write_1h UInt32,
  cost_micros UInt64,
  latency_ms UInt32,
  stop_reason LowCardinality(String),
  effort LowCardinality(String),
  max_tokens UInt32,
  tools Array(LowCardinality(String)),
  tool_chars Array(UInt32),
  tool_hashes Array(String),
  message_id String,
  run_outcome LowCardinality(String),
  run_proposals UInt16,
  run_findings UInt16,
  triage_look UInt8
) ENGINE = MergeTree
ORDER BY (project_id, at, run_id, step)
TTL toDateTime(at) + INTERVAL 13 MONTH
;
-- Each project's AI by month, kept after the rows go: what the operator view and Usage read for older months.
CREATE TABLE IF NOT EXISTS ai_calls_monthly (
  project_id LowCardinality(String),
  month Date,
  kind LowCardinality(String),
  model_served LowCardinality(String),
  plan LowCardinality(String),
  agent_id LowCardinality(String),
  calls UInt64,
  input_tokens UInt64,
  output_tokens UInt64,
  cache_read UInt64,
  cache_write UInt64,
  cost_micros UInt64
) ENGINE = SummingMergeTree
ORDER BY (project_id, month, kind, model_served, plan, agent_id)
;
CREATE MATERIALIZED VIEW IF NOT EXISTS ai_calls_monthly_mv TO ai_calls_monthly AS
SELECT project_id, toStartOfMonth(at) AS month, kind, model_served, plan, agent_id, count() AS calls, sum(input_tokens) AS input_tokens,
  sum(output_tokens) AS output_tokens, sum(cache_read) AS cache_read, sum(cache_write_5m + cache_write_1h) AS cache_write, sum(cost_micros) AS cost_micros
FROM ai_calls GROUP BY project_id, month, kind, model_served, plan, agent_id
;
-- The AI answers a project's visibility runs collected: one row per approved prompt and switched-on system per run,
-- through DataForSEO. A blank text is a call that failed or came back empty: missing, never "no mention". `stopped`: the
-- run stopped before it finished (the provider's account refused, or nothing answered); kept for what it cost, never
-- measured. The text is other systems' words, read as data only. Kept 13 months; one row policy like every project table.
CREATE TABLE IF NOT EXISTS ai_answers (
  project_id LowCardinality(String),
  at DateTime64(3, 'UTC'),
  run_id String,
  series LowCardinality(String),
  system LowCardinality(String),
  prompt_id LowCardinality(String),
  prompt String,
  location LowCardinality(String),
  language LowCardinality(String),
  text String,
  urls Array(String),
  request_id String,
  provider LowCardinality(String),
  cost_micros UInt64,
  stopped UInt8
) ENGINE = MergeTree
ORDER BY (project_id, at, run_id, system, prompt_id)
TTL toDateTime(at) + INTERVAL 13 MONTH
;
