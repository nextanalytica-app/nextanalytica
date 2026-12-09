-- nextanalytica analytics storage, v1 (DATA-ARCHITECTURE §7.3, §7.4, §7.5, §7.18). One file for the Go ingest and the
-- data package (packages/data), statements separated by lines holding only ';'. Every table lives in the project's
-- region (EU or US). Every row about visits carries `retention_days`, copied from the project at insert: free projects
-- keep 400 days (13 months with a margin); ClickHouse deletes by `day + retention_days` (§7.10). `day` is always the project's
-- own day, in its time zone (§7.1 rule 2). The shape before v1 is in schema-history/ for reference only.
--
-- Raw events: one row per thing that happened in the browser (§7.2). The project leads the sort key, then the day and
-- the visit, so a visit's events sit together (visits, funnels and paths read them in one range). Batches are
-- deduplicated by the ingest's insert token, so this is a (replicated) MergeTree, not a Replacing one, and reads need no FINAL.
CREATE TABLE IF NOT EXISTS events ON CLUSTER na (
  project_id LowCardinality(String),
  event_id UUID,
  ts DateTime64(3, 'UTC') CODEC(Delta(8), ZSTD(1)),
  received_at DateTime64(3, 'UTC') CODEC(Delta(8), ZSTD(1)),
  day Date,
  type LowCardinality(String),                        -- pageview, leave, click, form, vital, error, custom, order, identify, group, set, crawl
  name LowCardinality(String),                        -- custom/click name, form step, error kind
  session_id UInt64 CODEC(ZSTD(1)),
  seq UInt16 CODEC(T64, ZSTD(1)),
  pageview_id UInt64 CODEC(ZSTD(1)),
  visitor_id UInt64 CODEC(ZSTD(1)),                   -- daily hash before consent (§7.18); 0 never
  distinct_id String CODEC(ZSTD(3)),                  -- after consent: na_id or the site's user id; '' before
  person_id UUID,                                     -- resolved at ingest from person_distinct_id; zero before consent
  consented UInt8,
  group_keys Map(LowCardinality(String), String) CODEC(ZSTD(3)),
  hostname LowCardinality(String),                    -- an app's events: the app's id
  platform LowCardinality(String) DEFAULT 'web',      -- web, ios, android
  app_id LowCardinality(String),                      -- the bundle id or package name; '' on the web
  path LowCardinality(String),
  route LowCardinality(String),                       -- path with ids folded: /blog/:slug
  title LowCardinality(String),
  status UInt16 CODEC(T64, ZSTD(1)),                  -- HTTP status when the browser exposes it, else 0; a crawl row's response status
  bytes UInt32 CODEC(T64, ZSTD(1)),                   -- a crawl row's response size, 0 when the sender doesn't know it
  referrer_host LowCardinality(String),
  utm_source LowCardinality(String),
  utm_medium LowCardinality(String),
  utm_campaign LowCardinality(String),
  utm_term LowCardinality(String),
  utm_content LowCardinality(String),
  click_id_kind LowCardinality(String),               -- gclid, fbclid, msclkid, ...
  click_id String CODEC(ZSTD(3)),
  channel LowCardinality(String),                     -- §7.6 taxonomy, set at ingest
  ai_source LowCardinality(String),                   -- chatgpt, perplexity, claude, gemini, copilot, ...
  country LowCardinality(String),
  region LowCardinality(String),                      -- as Cloudflare names it: Lviv, California
  region_code LowCardinality(String),                 -- country and code: UA-46, US-CA
  city LowCardinality(String),
  device LowCardinality(String),                      -- desktop, mobile, tablet, other
  browser LowCardinality(String),
  os LowCardinality(String),
  os_version LowCardinality(String),                  -- apps only, as the phone says it
  device_model LowCardinality(String),                -- apps only: iPhone15,2, Pixel 8
  language LowCardinality(String),
  form_id LowCardinality(String),
  field LowCardinality(String),                       -- the field's name or label, never its value
  scroll_pct UInt8,
  engaged_ms UInt32 CODEC(T64, ZSTD(1)),
  lcp_ms UInt32 CODEC(T64, ZSTD(1)),
  inp_ms UInt32 CODEC(T64, ZSTD(1)),
  cls Float32 CODEC(ZSTD(1)),
  fcp_ms UInt32 CODEC(T64, ZSTD(1)),
  ttfb_ms UInt32 CODEC(T64, ZSTD(1)),
  error_hash UInt64 CODEC(ZSTD(1)),
  error_message String CODEC(ZSTD(3)),                -- scrubbed sample
  error_stack String CODEC(ZSTD(3)),                  -- an app error's stack, scrubbed, 4096 characters at most
  target_host LowCardinality(String),
  file_ext LowCardinality(String),
  props Map(LowCardinality(String), String) CODEC(ZSTD(3)),
  value_micros Int64 CODEC(ZSTD(1)),
  currency LowCardinality(String),
  order_ref String CODEC(ZSTD(3)),
  is_bot UInt8,
  bot_name LowCardinality(String),
  bot_owner LowCardinality(String),                   -- crawl rows: who runs the bot (openai, anthropic, ...)
  bot_purpose LowCardinality(String),                 -- crawl rows: user_fetch, search, training
  bot_verified LowCardinality(String),                -- crawl rows: verified, unverified, unknown (the owner's published ranges vouch for the address, or not, or no list)
  bot_sender LowCardinality(String),                  -- crawl rows: what sent the hit to us (cloudflare, wordpress, next, other)
  sample_rate UInt8 DEFAULT 1,                        -- 1 visitor in N kept over a plan's volume; each row stands for N
  tracker_version LowCardinality(String),
  release LowCardinality(String),                     -- the app's release the tag, a server event or a CDP call named (80 characters at most)
  retention_days UInt16 DEFAULT 400,
  INDEX ix_distinct distinct_id TYPE bloom_filter(0.01) GRANULARITY 1,
  INDEX ix_person person_id TYPE bloom_filter(0.01) GRANULARITY 1
) ENGINE = ReplicatedMergeTree
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, day, session_id, ts)
TTL day + toIntervalDay(retention_days)
SETTINGS replicated_deduplication_window = 1000
;
-- A database made before `release` gets it here (the migrate job applies this file; a new database already has it from the
-- statement above, so this changes nothing there). The ingest waits for it, as for any column it finds missing.
ALTER TABLE events ADD COLUMN IF NOT EXISTS release LowCardinality(String) AFTER tracker_version
;
-- The same for the app columns (a web event, and every event made before them, reads `platform` as web).
ALTER TABLE events ADD COLUMN IF NOT EXISTS platform LowCardinality(String) DEFAULT 'web' AFTER hostname,
  ADD COLUMN IF NOT EXISTS app_id LowCardinality(String) AFTER platform,
  ADD COLUMN IF NOT EXISTS os_version LowCardinality(String) AFTER os,
  ADD COLUMN IF NOT EXISTS device_model LowCardinality(String) AFTER os_version,
  ADD COLUMN IF NOT EXISTS error_stack String CODEC(ZSTD(3)) AFTER error_message
;
-- And for the region, its code and the city (a visit made before them has none).
ALTER TABLE events ADD COLUMN IF NOT EXISTS region LowCardinality(String) AFTER country,
  ADD COLUMN IF NOT EXISTS region_code LowCardinality(String) AFTER region,
  ADD COLUMN IF NOT EXISTS city LowCardinality(String) AFTER region_code
;
-- The same for the AI crawler columns (a `crawl` row: an AI bot's request to the site, sent by the site's server or CDN).
ALTER TABLE events ADD COLUMN IF NOT EXISTS bytes UInt32 CODEC(T64, ZSTD(1)) AFTER status,
  ADD COLUMN IF NOT EXISTS bot_owner LowCardinality(String) AFTER bot_name,
  ADD COLUMN IF NOT EXISTS bot_purpose LowCardinality(String) AFTER bot_owner,
  ADD COLUMN IF NOT EXISTS bot_verified LowCardinality(String) AFTER bot_purpose,
  ADD COLUMN IF NOT EXISTS bot_sender LowCardinality(String) AFTER bot_verified
;
-- A database made with 30 days as the default gets 400 here (only the default for new rows; rows already stored keep their value).
ALTER TABLE events MODIFY COLUMN retention_days UInt16 DEFAULT 400
;
-- One row per visit, assembled as its events arrive: partial rows merge, so a late event adds to its visit instead of
-- counting twice. Bots are left out. Conversions are counted later by the Rollup job (they depend on conversion_def,
-- which can change); the visit keeps what the raw events say.
CREATE TABLE IF NOT EXISTS sessions ON CLUSTER na (
  project_id LowCardinality(String),
  day Date,
  session_id UInt64,
  visitor_id SimpleAggregateFunction(max, UInt64),
  person_id SimpleAggregateFunction(max, UUID),
  consented SimpleAggregateFunction(max, UInt8),
  started_at SimpleAggregateFunction(min, DateTime64(3, 'UTC')),
  ended_at SimpleAggregateFunction(max, DateTime64(3, 'UTC')),
  pageviews SimpleAggregateFunction(sum, UInt64),
  events SimpleAggregateFunction(sum, UInt64),
  engaged_ms SimpleAggregateFunction(sum, UInt64),
  max_scroll SimpleAggregateFunction(max, UInt8),
  order_value_micros SimpleAggregateFunction(sum, Int64),
  entry_path AggregateFunction(argMin, LowCardinality(String), DateTime64(3, 'UTC')),
  entry_route AggregateFunction(argMin, LowCardinality(String), DateTime64(3, 'UTC')),
  exit_path AggregateFunction(argMax, LowCardinality(String), DateTime64(3, 'UTC')),
  hostname SimpleAggregateFunction(max, LowCardinality(String)),
  referrer_host SimpleAggregateFunction(max, LowCardinality(String)),
  utm_source SimpleAggregateFunction(max, LowCardinality(String)),
  utm_medium SimpleAggregateFunction(max, LowCardinality(String)),
  utm_campaign SimpleAggregateFunction(max, LowCardinality(String)),
  utm_term SimpleAggregateFunction(max, LowCardinality(String)),
  utm_content SimpleAggregateFunction(max, LowCardinality(String)),
  click_id_kind SimpleAggregateFunction(max, LowCardinality(String)),
  channel SimpleAggregateFunction(max, LowCardinality(String)),
  ai_source SimpleAggregateFunction(max, LowCardinality(String)),
  country SimpleAggregateFunction(max, LowCardinality(String)),
  region SimpleAggregateFunction(max, LowCardinality(String)),
  region_code SimpleAggregateFunction(max, LowCardinality(String)),
  city SimpleAggregateFunction(max, LowCardinality(String)),
  device SimpleAggregateFunction(max, LowCardinality(String)),
  browser SimpleAggregateFunction(max, LowCardinality(String)),
  os SimpleAggregateFunction(max, LowCardinality(String)),
  platform SimpleAggregateFunction(max, LowCardinality(String)) DEFAULT 'web',
  release SimpleAggregateFunction(max, LowCardinality(String)),
  os_version SimpleAggregateFunction(max, LowCardinality(String)),
  device_model SimpleAggregateFunction(max, LowCardinality(String)),
  weight SimpleAggregateFunction(max, UInt8),
  retention_days SimpleAggregateFunction(max, UInt16),
  INDEX ix_person person_id TYPE bloom_filter(0.01) GRANULARITY 1
) ENGINE = ReplicatedAggregatingMergeTree
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, day, session_id)
TTL day + toIntervalDay(retention_days)
-- A replayed batch is deduplicated here too (the ingest inserts with deduplicate_blocks_in_dependent_materialized_views).
SETTINGS replicated_deduplication_window = 1000
;
-- A database made before the app columns gets them here (a visit made before them reads `platform` as web).
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS platform SimpleAggregateFunction(max, LowCardinality(String)) DEFAULT 'web' AFTER os,
  ADD COLUMN IF NOT EXISTS release SimpleAggregateFunction(max, LowCardinality(String)) AFTER platform,
  ADD COLUMN IF NOT EXISTS os_version SimpleAggregateFunction(max, LowCardinality(String)) AFTER release,
  ADD COLUMN IF NOT EXISTS device_model SimpleAggregateFunction(max, LowCardinality(String)) AFTER os_version
;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS region SimpleAggregateFunction(max, LowCardinality(String)) AFTER country,
  ADD COLUMN IF NOT EXISTS region_code SimpleAggregateFunction(max, LowCardinality(String)) AFTER region,
  ADD COLUMN IF NOT EXISTS city SimpleAggregateFunction(max, LowCardinality(String)) AFTER region_code
;
-- The view that fills it. A database made before the view's last change (the place columns) gets its query from the
-- MODIFY QUERY below, in one step: no event is missed or counted twice. On a database already at this query it sets the
-- same query again. The CREATE and the MODIFY QUERY say the same query (schema_test.go checks it).
CREATE MATERIALIZED VIEW IF NOT EXISTS sessions_mv TO sessions AS
SELECT project_id, day, session_id,
  max(visitor_id) AS visitor_id, max(person_id) AS person_id, max(consented) AS consented,
  min(ts) AS started_at, max(ts) AS ended_at,
  countIf(type = 'pageview') AS pageviews, count() AS events, sum(engaged_ms) AS engaged_ms, max(scroll_pct) AS max_scroll,
  sumIf(value_micros, type = 'order') AS order_value_micros,
  argMinStateIf(path, ts, type = 'pageview') AS entry_path, argMinStateIf(route, ts, type = 'pageview') AS entry_route,
  argMaxStateIf(path, ts, type = 'pageview') AS exit_path,
  max(hostname) AS hostname, max(referrer_host) AS referrer_host,
  max(utm_source) AS utm_source, max(utm_medium) AS utm_medium, max(utm_campaign) AS utm_campaign,
  max(utm_term) AS utm_term, max(utm_content) AS utm_content, max(click_id_kind) AS click_id_kind,
  max(channel) AS channel, max(ai_source) AS ai_source, max(country) AS country, max(device) AS device,
  max(browser) AS browser, max(os) AS os, max(sample_rate) AS weight, max(retention_days) AS retention_days,
  max(platform) AS platform, max(release) AS release, max(os_version) AS os_version, max(device_model) AS device_model,
  max(region) AS region, max(region_code) AS region_code, max(city) AS city
FROM events WHERE is_bot = 0 AND type NOT IN ('identify', 'group', 'set')
GROUP BY project_id, day, session_id
;
ALTER TABLE sessions_mv MODIFY QUERY
SELECT project_id, day, session_id,
  max(visitor_id) AS visitor_id, max(person_id) AS person_id, max(consented) AS consented,
  min(ts) AS started_at, max(ts) AS ended_at,
  countIf(type = 'pageview') AS pageviews, count() AS events, sum(engaged_ms) AS engaged_ms, max(scroll_pct) AS max_scroll,
  sumIf(value_micros, type = 'order') AS order_value_micros,
  argMinStateIf(path, ts, type = 'pageview') AS entry_path, argMinStateIf(route, ts, type = 'pageview') AS entry_route,
  argMaxStateIf(path, ts, type = 'pageview') AS exit_path,
  max(hostname) AS hostname, max(referrer_host) AS referrer_host,
  max(utm_source) AS utm_source, max(utm_medium) AS utm_medium, max(utm_campaign) AS utm_campaign,
  max(utm_term) AS utm_term, max(utm_content) AS utm_content, max(click_id_kind) AS click_id_kind,
  max(channel) AS channel, max(ai_source) AS ai_source, max(country) AS country, max(device) AS device,
  max(browser) AS browser, max(os) AS os, max(sample_rate) AS weight, max(retention_days) AS retention_days,
  max(platform) AS platform, max(release) AS release, max(os_version) AS os_version, max(device_model) AS device_model,
  max(region) AS region, max(region_code) AS region_code, max(city) AS city
FROM events WHERE is_bot = 0 AND type NOT IN ('identify', 'group', 'set')
GROUP BY project_id, day, session_id
;
-- People (§7.18): created after consent. Properties are JSON text: identify/set merge them key by key, last write wins.
CREATE TABLE IF NOT EXISTS persons ON CLUSTER na (
  project_id LowCardinality(String),
  person_id UUID,
  created_at DateTime64(3, 'UTC'),
  last_seen_at DateTime64(3, 'UTC'),
  is_identified UInt8,
  properties String CODEC(ZSTD(3)),
  version UInt64,
  is_deleted UInt8,
  retention_days UInt16 DEFAULT 400
) ENGINE = ReplicatedReplacingMergeTree(version, is_deleted)
ORDER BY (project_id, person_id)
SETTINGS replicated_deduplication_window = 0
;
ALTER TABLE persons MODIFY COLUMN retention_days UInt16 DEFAULT 400
;
-- Every id a person has had. A merge rewrites rows to the surviving person; reads join events through this table, so
-- old events follow a merge without being rewritten.
CREATE TABLE IF NOT EXISTS person_distinct_id ON CLUSTER na (
  project_id LowCardinality(String),
  distinct_id String,
  person_id UUID,
  version UInt64,
  is_deleted UInt8
) ENGINE = ReplicatedReplacingMergeTree(version, is_deleted)
ORDER BY (project_id, distinct_id)
SETTINGS replicated_deduplication_window = 0
;
CREATE TABLE IF NOT EXISTS groups ON CLUSTER na (
  project_id LowCardinality(String),
  group_type LowCardinality(String),
  group_key String,
  created_at DateTime64(3, 'UTC'),
  properties String CODEC(ZSTD(3)),
  version UInt64
) ENGINE = ReplicatedReplacingMergeTree(version)
ORDER BY (project_id, group_type, group_key)
SETTINGS replicated_deduplication_window = 0
;
-- Cohort membership, computed every hour and on demand from the cohort's definition (Postgres `cohort`, §7.18).
CREATE TABLE IF NOT EXISTS cohort_people ON CLUSTER na (
  project_id LowCardinality(String),
  cohort_key LowCardinality(String),
  person_id UUID,
  computed_at DateTime
) ENGINE = ReplicatedReplacingMergeTree(computed_at)
ORDER BY (project_id, cohort_key, person_id)
SETTINGS replicated_deduplication_window = 0
;
-- Rollups (§7.4): counts only, one row per project day and dimensions, rebuilt by the Rollup job (today every 10
-- minutes, a closed day once 3 hours after the project's midnight, everything kept when the time zone or the
-- conversion definitions change). Counts add up across days and keys. Unique visitors and people are not here: they
-- are counted from `sessions` (measured: HyperLogLog states made rollups larger than the raw events).
-- Each count is already weighted by `sample_rate`.
CREATE TABLE IF NOT EXISTS r_pages_daily ON CLUSTER na (
  project_id LowCardinality(String), day Date,
  hostname LowCardinality(String), route LowCardinality(String), path LowCardinality(String),
  device LowCardinality(String), channel LowCardinality(String), country LowCardinality(String),
  pageviews UInt64, visits UInt64, entries UInt64, exits UInt64, bounces UInt64,
  scroll_sum UInt64, scroll_n UInt64, engaged_ms UInt64,
  built_at DateTime, retention_days UInt16, build UInt64
) ENGINE = ReplicatedReplacingMergeTree(built_at)
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, day, hostname, route, path, device, channel, country, build)
TTL day + toIntervalDay(retention_days)
SETTINGS replicated_deduplication_window = 0
;
CREATE TABLE IF NOT EXISTS r_acquisition_daily ON CLUSTER na (
  project_id LowCardinality(String), day Date,
  channel LowCardinality(String), ai_source LowCardinality(String), referrer_host LowCardinality(String),
  utm_source LowCardinality(String), utm_medium LowCardinality(String), utm_campaign LowCardinality(String),
  utm_term LowCardinality(String), landing_route LowCardinality(String), device LowCardinality(String), country LowCardinality(String),
  visits UInt64, bounces UInt64, pageviews UInt64, engaged_ms UInt64,
  conversions Map(LowCardinality(String), UInt64), conversion_value_micros Map(LowCardinality(String), Int64),
  built_at DateTime, retention_days UInt16, build UInt64
) ENGINE = ReplicatedReplacingMergeTree(built_at)
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, day, channel, ai_source, referrer_host, utm_source, utm_medium, utm_campaign, utm_term, landing_route, device, country, build)
TTL day + toIntervalDay(retention_days)
SETTINGS replicated_deduplication_window = 0
;
CREATE TABLE IF NOT EXISTS r_conversions_daily ON CLUSTER na (
  project_id LowCardinality(String), day Date, conversion LowCardinality(String),
  channel LowCardinality(String), ai_source LowCardinality(String), referrer_host LowCardinality(String),
  utm_source LowCardinality(String), utm_medium LowCardinality(String), utm_campaign LowCardinality(String),
  utm_term LowCardinality(String), click_id_kind LowCardinality(String), landing_route LowCardinality(String),
  device LowCardinality(String), country LowCardinality(String), currency LowCardinality(String),
  conversions UInt64, value_micros Int64,
  built_at DateTime, retention_days UInt16, build UInt64
) ENGINE = ReplicatedReplacingMergeTree(built_at)
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, day, conversion, channel, ai_source, referrer_host, utm_source, utm_medium, utm_campaign, utm_term, click_id_kind, landing_route, device, country, currency, build)
TTL day + toIntervalDay(retention_days)
SETTINGS replicated_deduplication_window = 0
;
CREATE TABLE IF NOT EXISTS r_forms_daily ON CLUSTER na (
  project_id LowCardinality(String), day Date,
  form_id LowCardinality(String), field LowCardinality(String), route LowCardinality(String), device LowCardinality(String),
  starts UInt64, reached UInt64, abandoned UInt64, submits UInt64,
  built_at DateTime, retention_days UInt16, build UInt64
) ENGINE = ReplicatedReplacingMergeTree(built_at)
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, day, form_id, field, route, device, build)
TTL day + toIntervalDay(retention_days)
SETTINGS replicated_deduplication_window = 0
;
-- Speed keeps quantile states (not counts): p75 can't be added up from daily p75s.
CREATE TABLE IF NOT EXISTS r_vitals_daily ON CLUSTER na (
  project_id LowCardinality(String), day Date, route LowCardinality(String), device LowCardinality(String),
  samples UInt64,
  lcp AggregateFunction(quantilesTDigest(0.5, 0.75, 0.9, 0.95, 0.99), UInt32),
  inp AggregateFunction(quantilesTDigest(0.5, 0.75, 0.9, 0.95, 0.99), UInt32),
  cls AggregateFunction(quantilesTDigest(0.5, 0.75, 0.9, 0.95, 0.99), Float32),
  fcp AggregateFunction(quantilesTDigest(0.5, 0.75, 0.9, 0.95, 0.99), UInt32),
  ttfb AggregateFunction(quantilesTDigest(0.5, 0.75, 0.9, 0.95, 0.99), UInt32),
  built_at DateTime, retention_days UInt16, build UInt64
) ENGINE = ReplicatedReplacingMergeTree(built_at)
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, day, route, device, build)
TTL day + toIntervalDay(retention_days)
SETTINGS replicated_deduplication_window = 0
;
CREATE TABLE IF NOT EXISTS r_errors_daily ON CLUSTER na (
  project_id LowCardinality(String), day Date, route LowCardinality(String),
  kind LowCardinality(String),                        -- script_error, request_failed, not_found
  error_hash UInt64, sample String, referrer_route LowCardinality(String),
  count UInt64, visits UInt64,
  built_at DateTime, retention_days UInt16, build UInt64
) ENGINE = ReplicatedReplacingMergeTree(built_at)
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, day, route, kind, error_hash, referrer_route, build)
TTL day + toIntervalDay(retention_days)
SETTINGS replicated_deduplication_window = 0
;
-- AI crawler fetches: hits per bot, route and response class, counted from `crawl` rows (is_bot = 1, so no visit or
-- pageview rollup sees them). status_class is 2xx, 3xx, 4xx, 5xx, or unknown for status 0.
CREATE TABLE IF NOT EXISTS r_crawls_daily ON CLUSTER na (
  project_id LowCardinality(String), day Date,
  bot_name LowCardinality(String), bot_owner LowCardinality(String), bot_purpose LowCardinality(String),
  bot_verified LowCardinality(String), bot_sender LowCardinality(String), ai_source LowCardinality(String),
  route LowCardinality(String), status_class LowCardinality(String),
  hits UInt64,
  built_at DateTime, retention_days UInt16, build UInt64
) ENGINE = ReplicatedReplacingMergeTree(built_at)
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, day, bot_name, bot_owner, bot_purpose, bot_verified, bot_sender, ai_source, route, status_class, build)
TTL day + toIntervalDay(retention_days)
SETTINGS replicated_deduplication_window = 0
;
CREATE TABLE IF NOT EXISTS r_events_daily ON CLUSTER na (
  project_id LowCardinality(String), day Date,
  type LowCardinality(String), name LowCardinality(String), route LowCardinality(String), device LowCardinality(String),
  count UInt64, prop_keys Array(LowCardinality(String)),
  built_at DateTime, retention_days UInt16, build UInt64
) ENGINE = ReplicatedReplacingMergeTree(built_at)
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, day, type, name, route, device, build)
TTL day + toIntervalDay(retention_days)
SETTINGS replicated_deduplication_window = 0
;
-- A rebuild writes its rows under a new build and switches readers to it with one row in r_builds, then deletes older
-- builds: a reader keeps the rows whose (day, build) is the day's newest marker, so it never sees a day half-built.
-- A table made before builds gets the column and key here (no DEFAULT: MODIFY ORDER BY refuses one; old rows read 0).
ALTER TABLE r_pages_daily ADD COLUMN IF NOT EXISTS build UInt64, MODIFY ORDER BY (project_id, day, hostname, route, path, device, channel, country, build)
;
ALTER TABLE r_acquisition_daily ADD COLUMN IF NOT EXISTS build UInt64, MODIFY ORDER BY (project_id, day, channel, ai_source, referrer_host, utm_source, utm_medium, utm_campaign, utm_term, landing_route, device, country, build)
;
ALTER TABLE r_conversions_daily ADD COLUMN IF NOT EXISTS build UInt64, MODIFY ORDER BY (project_id, day, conversion, channel, ai_source, referrer_host, utm_source, utm_medium, utm_campaign, utm_term, click_id_kind, landing_route, device, country, currency, build)
;
ALTER TABLE r_forms_daily ADD COLUMN IF NOT EXISTS build UInt64, MODIFY ORDER BY (project_id, day, form_id, field, route, device, build)
;
ALTER TABLE r_vitals_daily ADD COLUMN IF NOT EXISTS build UInt64, MODIFY ORDER BY (project_id, day, route, device, build)
;
ALTER TABLE r_errors_daily ADD COLUMN IF NOT EXISTS build UInt64, MODIFY ORDER BY (project_id, day, route, kind, error_hash, referrer_route, build)
;
ALTER TABLE r_crawls_daily ADD COLUMN IF NOT EXISTS build UInt64, MODIFY ORDER BY (project_id, day, bot_name, bot_owner, bot_purpose, bot_verified, bot_sender, ai_source, route, status_class, build)
;
ALTER TABLE r_events_daily ADD COLUMN IF NOT EXISTS build UInt64, MODIFY ORDER BY (project_id, day, type, name, route, device, build)
;
CREATE TABLE IF NOT EXISTS r_builds ON CLUSTER na (
  project_id LowCardinality(String), day Date, build UInt64, retention_days UInt16
) ENGINE = ReplicatedReplacingMergeTree(build)
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, day)
TTL day + toIntervalDay(retention_days)
SETTINGS replicated_deduplication_window = 0
;
-- Days stored before builds read as build 0. Runs on every deploy; inserts nothing once every stored day has a marker.
INSERT INTO r_builds (project_id, day, build, retention_days)
SELECT project_id, day, 0, max(retention_days) FROM (
  SELECT project_id, day, retention_days FROM r_pages_daily UNION ALL SELECT project_id, day, retention_days FROM r_acquisition_daily
  UNION ALL SELECT project_id, day, retention_days FROM r_conversions_daily UNION ALL SELECT project_id, day, retention_days FROM r_forms_daily
  UNION ALL SELECT project_id, day, retention_days FROM r_vitals_daily UNION ALL SELECT project_id, day, retention_days FROM r_errors_daily
  UNION ALL SELECT project_id, day, retention_days FROM r_crawls_daily UNION ALL SELECT project_id, day, retention_days FROM r_events_daily
) GROUP BY project_id, day
HAVING (project_id, day) NOT IN (SELECT project_id, day FROM r_builds)
;
-- Sources, one table per kind whatever the vendor (§7.5). Days are the source's own days (an ad account's time zone,
-- Google's day for Search Console); answers say so when they differ from the project's.
CREATE TABLE IF NOT EXISTS src_ads_daily ON CLUSTER na (
  project_id LowCardinality(String), source LowCardinality(String), account_id String, day Date,
  campaign_id String, campaign_name String, ad_group_id String, ad_group_name String,
  keyword_id String, keyword_text String, match_type LowCardinality(String),
  spend_micros Int64, currency LowCardinality(String), impressions UInt64, clicks UInt64,
  platform_conversions Float64, platform_conversion_value_micros Int64,
  synced_at DateTime, retention_days UInt16 DEFAULT 400
) ENGINE = ReplicatedReplacingMergeTree(synced_at)
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, source, account_id, day, campaign_id, ad_group_id, keyword_id)
TTL day + toIntervalDay(retention_days)
SETTINGS replicated_deduplication_window = 0
;
ALTER TABLE src_ads_daily MODIFY COLUMN retention_days UInt16 DEFAULT 400
;
-- Ads by ad (Meta, Google): the ad's own day of spend and platform-counted purchases, apart from src_ads_daily so
-- neither replaces the other's rows.
CREATE TABLE IF NOT EXISTS src_ads_ad_daily ON CLUSTER na (
  project_id LowCardinality(String), source LowCardinality(String), account_id String, day Date,
  campaign_id String, campaign_name String, ad_set_id String, ad_set_name String, ad_id String, ad_name String,
  spend_micros Int64, currency LowCardinality(String), impressions UInt64, clicks UInt64,
  platform_purchases Float64, platform_purchase_value_micros Int64,
  synced_at DateTime, retention_days UInt16 DEFAULT 400
) ENGINE = ReplicatedReplacingMergeTree(synced_at)
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, source, account_id, day, campaign_id, ad_set_id, ad_id)
TTL day + toIntervalDay(retention_days)
SETTINGS replicated_deduplication_window = 0
;
-- Google's click ids to the ad that got the click (a visit's gclid names its ad).
CREATE TABLE IF NOT EXISTS src_gclid_ads ON CLUSTER na (
  project_id LowCardinality(String), account_id String, day Date, gclid String,
  campaign_id String, ad_set_id String, ad_id String,
  synced_at DateTime, retention_days UInt16 DEFAULT 400
) ENGINE = ReplicatedReplacingMergeTree(synced_at)
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, day, gclid)
TTL day + toIntervalDay(retention_days)
SETTINGS replicated_deduplication_window = 0
;
-- Which days of Google's click_view each ad account was asked about, once the day is settled: a gclid Google never
-- resolves (App campaigns, an account we don't read) doesn't have its day asked again, and a cut backfill resumes.
CREATE TABLE IF NOT EXISTS src_gclid_asked ON CLUSTER na (
  project_id LowCardinality(String), account_id String, day Date,
  synced_at DateTime, retention_days UInt16 DEFAULT 400
) ENGINE = ReplicatedReplacingMergeTree(synced_at)
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, account_id, day)
TTL day + toIntervalDay(retention_days)
SETTINGS replicated_deduplication_window = 0
;
-- Which Meta ads carry the `ad_{{ad.id}}` tag in their URL, and which are delivering now. No day: one row per ad.
CREATE TABLE IF NOT EXISTS src_ads_meta_tags ON CLUSTER na (
  project_id LowCardinality(String), account_id String, ad_id String, ad_name String,
  campaign_id String, campaign_name String, delivering UInt8, tagged UInt8,
  synced_at DateTime, retention_days UInt16 DEFAULT 400
) ENGINE = ReplicatedReplacingMergeTree(synced_at)
ORDER BY (project_id, account_id, ad_id)
TTL toDate(synced_at) + toIntervalDay(retention_days)
SETTINGS replicated_deduplication_window = 0
;
CREATE TABLE IF NOT EXISTS src_search_daily ON CLUSTER na (
  project_id LowCardinality(String), day Date, page String, query String,
  device LowCardinality(String), country LowCardinality(String),
  clicks UInt64, impressions UInt64, position_weighted Float64,   -- sum of position x impressions; divide by impressions
  synced_at DateTime, retention_days UInt16 DEFAULT 400
) ENGINE = ReplicatedReplacingMergeTree(synced_at)
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, day, page, query, device, country)
TTL day + toIntervalDay(retention_days)
SETTINGS replicated_deduplication_window = 0
;
ALTER TABLE src_search_daily MODIFY COLUMN retention_days UInt16 DEFAULT 400
;
-- Bing Webmaster Tools: Bing's own weekly points (its API updates them once a week), by query (page '') and by page
-- (query ''), apart from Google's table, so neither replaces the other's rows.
CREATE TABLE IF NOT EXISTS src_bing_daily ON CLUSTER na (
  project_id LowCardinality(String), day Date, page String, query String,
  clicks UInt64, impressions UInt64, position_weighted Float64,   -- Bing's average impression position x impressions
  synced_at DateTime, retention_days UInt16 DEFAULT 400
) ENGINE = ReplicatedReplacingMergeTree(synced_at)
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, day, page, query)
TTL day + toIntervalDay(retention_days)
SETTINGS replicated_deduplication_window = 0
;
ALTER TABLE src_bing_daily MODIFY COLUMN retention_days UInt16 DEFAULT 400
;
CREATE TABLE IF NOT EXISTS src_revenue ON CLUSTER na (
  project_id LowCardinality(String), source LowCardinality(String), ref_id String,
  at DateTime64(3, 'UTC'), day Date,
  kind LowCardinality(String),                        -- payment, refund, order, deal
  status LowCardinality(String), amount_micros Int64, currency LowCardinality(String), product String,
  session_id UInt64, distinct_id String, landing_route LowCardinality(String),
  utm_source LowCardinality(String), utm_campaign LowCardinality(String),
  synced_at DateTime, retention_days UInt16 DEFAULT 400
) ENGINE = ReplicatedReplacingMergeTree(synced_at)
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, source, ref_id)
TTL day + toIntervalDay(retention_days)
SETTINGS replicated_deduplication_window = 0
;
ALTER TABLE src_revenue MODIFY COLUMN retention_days UInt16 DEFAULT 400
;
-- the channel of the visit the revenue is credited to: Shopify's record of the buyer's last visit; empty for Stripe and Odoo
ALTER TABLE src_revenue ADD COLUMN IF NOT EXISTS channel LowCardinality(String) DEFAULT '' AFTER utm_campaign
;
-- who bought (Shopify): `shopify:<shop>:<customer id>`; empty for a guest checkout and for Stripe and Odoo
ALTER TABLE src_revenue ADD COLUMN IF NOT EXISTS customer_ref String DEFAULT '' AFTER channel
;
-- the SHA-256 of the order's email, trimmed and lower-cased (never the email); empty when the source can't read it
ALTER TABLE src_revenue ADD COLUMN IF NOT EXISTS email_hash String DEFAULT '' AFTER customer_ref
;
-- what may never come back on a revenue source's re-pull (plan 2026-11-30-shopify-pixel-2): an erased visitor's distinct
-- id (blanked on the row), a Shopify customer or order Shopify asked us to redact (the row is left out); kept 400 days,
-- past any re-pull window
CREATE TABLE IF NOT EXISTS revenue_redactions ON CLUSTER na (
  project_id LowCardinality(String), kind LowCardinality(String), value String, at DateTime
) ENGINE = ReplicatedReplacingMergeTree(at)
ORDER BY (project_id, kind, value)
TTL at + toIntervalDay(400)
SETTINGS replicated_deduplication_window = 0
;
CREATE TABLE IF NOT EXISTS src_analytics_daily ON CLUSTER na (
  project_id LowCardinality(String), day Date,
  source_medium LowCardinality(String), campaign LowCardinality(String),
  sessions UInt64, key_events UInt64,
  synced_at DateTime, retention_days UInt16 DEFAULT 400
) ENGINE = ReplicatedReplacingMergeTree(synced_at)
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, day, source_medium, campaign)
TTL day + toIntervalDay(retention_days)
SETTINGS replicated_deduplication_window = 0
;
ALTER TABLE src_analytics_daily MODIFY COLUMN retention_days UInt16 DEFAULT 400
;
CREATE TABLE IF NOT EXISTS src_analytics_pages_daily ON CLUSTER na (
  project_id LowCardinality(String), day Date, page_path String,
  pageviews UInt64, entries UInt64,
  synced_at DateTime, retention_days UInt16 DEFAULT 400
) ENGINE = ReplicatedReplacingMergeTree(synced_at)
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, day, page_path)
TTL day + toIntervalDay(retention_days)
SETTINGS replicated_deduplication_window = 0
;
ALTER TABLE src_analytics_pages_daily MODIFY COLUMN retention_days UInt16 DEFAULT 400
;
CREATE TABLE IF NOT EXISTS src_analytics_geo_daily ON CLUSTER na (
  project_id LowCardinality(String), day Date,
  country LowCardinality(String), device LowCardinality(String),
  sessions UInt64, key_events UInt64,
  synced_at DateTime, retention_days UInt16 DEFAULT 400
) ENGINE = ReplicatedReplacingMergeTree(synced_at)
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, day, country, device)
TTL day + toIntervalDay(retention_days)
SETTINGS replicated_deduplication_window = 0
;
ALTER TABLE src_analytics_geo_daily MODIFY COLUMN retention_days UInt16 DEFAULT 400
;
CREATE TABLE IF NOT EXISTS fx_daily ON CLUSTER na (
  currency LowCardinality(String), day Date, rate_to_eur Float64, fetched_at DateTime
) ENGINE = ReplicatedReplacingMergeTree(fetched_at)
ORDER BY (currency, day)
SETTINGS replicated_deduplication_window = 0
;
-- The ingest's consumer offsets per batch, so a restart never inserts a batch twice.
CREATE TABLE IF NOT EXISTS ingest_batches ON CLUSTER na (
  grp LowCardinality(String),
  topic LowCardinality(String),
  part Int32,
  lo Int64,
  hi Int64,
  at DateTime64(3, 'UTC')
) ENGINE = ReplicatedReplacingMergeTree(at)
ORDER BY (grp, topic, part)
TTL toDateTime(at) + INTERVAL 7 DAY
SETTINGS replicated_deduplication_window = 0
;
-- Erasure requests (a person, a project): reads drop the subject at once, storage within 30 days (§7.10, §7.18).
CREATE TABLE IF NOT EXISTS erasures ON CLUSTER na (
  project_id LowCardinality(String),
  kind LowCardinality(String),                        -- person, project
  subject String,                                     -- person_id or project_id
  requested_at DateTime64(3, 'UTC'),
  done UInt8,
  updated DateTime64(3, 'UTC')
) ENGINE = ReplicatedReplacingMergeTree(updated)
ORDER BY (project_id, kind, subject)
TTL toDateTime(updated) + INTERVAL 45 DAY
SETTINGS replicated_deduplication_window = 0
;
-- MCP tool calls (MCP server analytics, phase 1): one row per tools/call a customer's MCP server answered, sent by
-- @nextanalytica/mcp-analytics through the edge's /m and the events topic. No argument values, no result content.
-- An SDK retry or a replayed batch writes a row again: the key is the SDK's own id, so reads use FINAL.
CREATE TABLE IF NOT EXISTS mcp_tool_calls ON CLUSTER na (
  project_id LowCardinality(String),
  day Date,
  event_id UUID,
  ts DateTime64(3, 'UTC') CODEC(Delta(8), ZSTD(1)),
  received_at DateTime64(3, 'UTC') CODEC(Delta(8), ZSTD(1)),
  server LowCardinality(String),
  server_version LowCardinality(String),
  tool LowCardinality(String),
  ok UInt8,
  error_kind LowCardinality(String),                  -- tool_error, protocol_error, exception; empty when ok
  duration_ms UInt32,
  client LowCardinality(String),
  client_version LowCardinality(String),
  client_source LowCardinality(String),               -- initialize, meta, none
  session_id String,
  session_source LowCardinality(String),              -- transport, traceparent, idle
  args_keys Array(LowCardinality(String)),
  result_size UInt32,
  sdk LowCardinality(String),
  retention_days UInt16 DEFAULT 400
) ENGINE = ReplicatedReplacingMergeTree(received_at)
PARTITION BY toYYYYMM(day)
ORDER BY (project_id, day, event_id)
TTL day + toIntervalDay(retention_days)
SETTINGS replicated_deduplication_window = 0
;
