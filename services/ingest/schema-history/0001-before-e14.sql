-- An older database (the shape long-lived development databases of the reused code base were left in): version 2
-- of events without the behaviour, recording and sampling columns; `sessions` and its view without the place below the
-- country, the assistant and the experiment; `daily`'s view with fewer dimensions; `checks` without the certificate;
-- `archive_log` without the tracker versions; `episodes` without its cost in micro-dollars; no `sales`, no
-- `page_versions`, no skip indexes. Reconstructed, not a copy of a shipped file. The ingest's integration test
-- (schema_integration_test.go) builds it and checks that the ingest waits on it, changing nothing.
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
  tracker_version LowCardinality(String)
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
  country SimpleAggregateFunction(max, LowCardinality(String))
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
  max(country) AS country
FROM events WHERE is_bot = 0
GROUP BY project_id, day, session_id
;
-- Daily totals by every report dimension: one row per project, day, dimension and key, counts only (they add up across
-- days and keys). For a dimension of the session (channel, source, country, device, landing page…), `entries` is the
-- number of sessions that began with it; unique visitors come from `sessions`. No HyperLogLog states here: measured,
-- they made this table larger than the raw events.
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
  countIf(type = 'pageview') AS pageviews, countIf(type = 'pageview' AND seq = 1) AS entries, count() AS events,
  countIf(type = 'goal') AS goals, sum(goal_value) AS goal_value, sum(revenue) AS revenue, sum(engaged_ms) AS engaged_ms
FROM events
ARRAY JOIN [('all', ''), ('path', path), ('landing', landing_path), ('channel', channel), ('source', source), ('medium', medium),
  ('referrer', referrer_host), ('campaign', utm_campaign), ('country', country), ('device', device), ('browser', browser),
  ('os', os), ('goal', goal)] AS d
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
  countIf(type = 'pageview') AS pageviews, countIf(type = 'pageview' AND seq = 1) AS entries, count() AS events, countIf(type = 'goal') AS goals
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
-- Uptime checks: one row per check of one page from one region, by the checker every minute.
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
  error String
) ENGINE = MergeTree
PARTITION BY toYYYYMM(ts)
ORDER BY (project_id, ts, path)
TTL toDateTime(ts) + INTERVAL 13 MONTH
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
-- every archived day that holds them. One row per request, its latest state winning.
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
;
-- The daily archive: which project's day went to object storage, as which files, how many rows.
CREATE TABLE IF NOT EXISTS archive_log (
  project_id LowCardinality(String),
  day Date,
  part LowCardinality(String),
  files Array(String),
  rows UInt64,
  schema_version UInt8,
  updated DateTime64(3, 'UTC')
) ENGINE = ReplacingMergeTree(updated)
ORDER BY (project_id, part, day)
