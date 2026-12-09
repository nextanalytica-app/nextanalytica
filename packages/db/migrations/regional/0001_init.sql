-- Generated from DATA-ARCHITECTURE-nextanalytica.app.md §7 on 2026-11-16, then kept by hand. The doc and this file must agree.
-- One per data region (EU, US): everything about a project except who its members are (§7.12).

-- Regional: one database per data region; row-level security by project_id on every table
CREATE TABLE project (
  id             uuid PRIMARY KEY,                -- the same id as project_registry.project_id
  domain         text NOT NULL,                   -- the main domain; extra ones in project_domain
  tz             text NOT NULL,                   -- IANA name; set in Add a project, changed in Tracking (§7.1 rule 2)
  currency       char(3) NOT NULL,                -- the reporting currency (§7.13)
  pixel_key      text UNIQUE NOT NULL,            -- public; the tag's data-project value (§7.16)
  platform       text,                            -- webflow, wordpress, shopify, next…; a hint for the install page
  retention_days smallint NOT NULL DEFAULT 30,    -- copied onto every ClickHouse row at insert (§7.10)
  verified_at    timestamptz,                     -- the first page view from the domain with the key (§7.16)
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE project_domain (                     -- extra domains of a project, verified by the tag
  id          uuid PRIMARY KEY,
  project_id  uuid NOT NULL REFERENCES project(id),
  domain      text NOT NULL,
  verified_at timestamptz,
  UNIQUE (project_id, domain)
);

-- Sources (§7.5): read only
CREATE TABLE source (
  id           uuid PRIMARY KEY,
  project_id   uuid NOT NULL REFERENCES project(id),
  kind         text NOT NULL,                     -- google_ads, meta_ads, search_console, ga4, stripe, shopify…
  account_id   text NOT NULL,                     -- the vendor's account or property
  account_name text,
  status       text NOT NULL CHECK (status IN ('connected','error','disconnected')),
  currency     char(3),                           -- an ad account's own currency (§7.13)
  tz           text,                              -- the account's own days (§7.1 rule 2)
  secret_ref   text,                              -- secrets store; deleted on disconnect; never sent to a model or a browser
  connected_by uuid NOT NULL,                     -- an owner or admin
  connected_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, kind, account_id)
);

CREATE TABLE source_sync (                        -- the freshness every answer reports (§7.5)
  source_id         uuid PRIMARY KEY REFERENCES source(id) ON DELETE CASCADE,
  project_id        uuid NOT NULL,
  last_success_at   timestamptz,
  last_complete_day date,                         -- in the source's own days
  last_error        text,                         -- scrubbed of tokens (§12)
  last_error_at     timestamptz
);

CREATE TABLE campaign_link (                      -- an ad campaign and the utm_campaign values seen on landing (§7.5)
  project_id   uuid NOT NULL REFERENCES project(id),
  source_id    uuid NOT NULL REFERENCES source(id) ON DELETE CASCADE,
  campaign_id  text NOT NULL,
  utm_campaign text NOT NULL,
  how          text NOT NULL CHECK (how IN ('click_id','name','agent')),   -- learned, or fixed with link_campaign
  set_by       uuid,                              -- the member whose agent called link_campaign
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, source_id, campaign_id, utm_campaign)
);

CREATE TABLE conversion_def (
  project_id uuid NOT NULL REFERENCES project(id),
  key        text NOT NULL,                     -- 'signup', 'demo', 'purchase', or the project's own
  label      text NOT NULL,                     -- 'Demo requests'
  kind       text NOT NULL CHECK (kind IN ('signup','lead','purchase','other')),
  rule       jsonb NOT NULL,                    -- {"event":"demo_submit"} | {"form":"demo","step":"submit"} | {"path":"/thanks"} | {"order":true} | {"source":"stripe"}
  value      jsonb,                             -- {"from":"event"} or {"fixed":{"amount_micros":..,"currency":"EUR"}}
  created_by uuid, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, key)
);

CREATE TABLE timeline_event (
  id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES project(id),
  at timestamptz NOT NULL, day date NOT NULL,             -- day in the project's tz
  kind text NOT NULL CHECK (kind IN ('launch','campaign','price','sale','outage','site_change','tag','source','conversion','note')),
  title text NOT NULL CHECK (length(title) <= 200), detail text,
  origin text NOT NULL CHECK (origin IN ('person','agent','detected','connector')),
  ref jsonb,                                              -- e.g. {"source":"google_ads","campaign_id":"..."}
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now()
);

-- Skills, schedules and the runner (§5)
CREATE TABLE skill (
  id          uuid PRIMARY KEY,
  project_id  uuid NOT NULL REFERENCES project(id),
  slug        text NOT NULL,                      -- 'wasted-ad-spend'
  origin      text NOT NULL CHECK (origin IN ('builtin','store','member')),
  owner_id    uuid,                               -- the member who owns it; NULL for built-in skills
  copied_from uuid REFERENCES skill(id),          -- set when copied from a teammate's skill
  version     int  NOT NULL DEFAULT 1,            -- store copies keep the version they came with
  md          text NOT NULL,                      -- the SKILL.md, frontmatter included
  check_rule  text,                               -- a rule from our list (§7.14), or NULL
  UNIQUE NULLS NOT DISTINCT (project_id, owner_id, slug)
);

CREATE TABLE skill_on (
  project_id uuid NOT NULL REFERENCES project(id),
  member_id  uuid NOT NULL,                       -- global member id (two layers, above)
  skill_id   uuid NOT NULL REFERENCES skill(id),
  since      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, member_id, skill_id)
);

CREATE TABLE skill_schedule (
  project_id  uuid NOT NULL REFERENCES project(id),
  member_id   uuid NOT NULL,
  skill_id    uuid NOT NULL REFERENCES skill(id),
  cron        text NOT NULL,                      -- 5 fields; at most once an hour
  tz          text NOT NULL,                      -- the project's time zone unless the member picks another
  "on"        boolean NOT NULL DEFAULT true,
  last_run_at timestamptz,
  next_run_at timestamptz,
  PRIMARY KEY (project_id, member_id, skill_id)
);

CREATE TABLE runner_consent (
  project_id   uuid NOT NULL REFERENCES project(id),
  member_id    uuid NOT NULL,
  allowed      boolean NOT NULL,
  client       text,                              -- from the MCP handshake (clientInfo): 'claude-code', 'claude.ai'… (§16 item 28)
  has_routines boolean NOT NULL DEFAULT false,    -- set once the test run after consent passed
  at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, member_id)
);

CREATE TABLE runner (                             -- a member's cloud routine; one row per project it runs for
  project_id         uuid NOT NULL REFERENCES project(id),
  member_id          uuid NOT NULL,
  adapter            text NOT NULL CHECK (adapter IN ('routine-api','routine-scheduled','agent-sdk-byok')),
  routine_id         text,                        -- NULL for routine-scheduled
  trigger_secret_ref text,                        -- secrets store; NULL for routine-scheduled
  status             text NOT NULL CHECK (status IN ('ok','failing','revoked')),
  last_seen_at       timestamptz,
  PRIMARY KEY (project_id, member_id)
);

CREATE TABLE run (
  id               uuid PRIMARY KEY,
  project_id       uuid NOT NULL REFERENCES project(id),
  skill_id         uuid NOT NULL REFERENCES skill(id),
  for_member_id    uuid NOT NULL,                 -- the skill's owner, who gets the finding
  runner_member_id uuid,                          -- whose Claude ran it; set when fired
  ticket           text UNIQUE NOT NULL,          -- single-use (§10.2)
  status           text NOT NULL CHECK (status IN ('queued','fired','running','done','missed','stalled','failed')),
  reason           text,                          -- why missed, stalled or failed
  period_from      timestamptz,                   -- what the run looks at: since the skill's last run
  period_to        timestamptz,
  session_url      text,                          -- "Open in Claude"
  fired_at         timestamptz,
  finished_at      timestamptz
);

CREATE TABLE insight (
  id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES project(id),
  kind text NOT NULL CHECK (kind IN ('signal','finding')),
  rule text, skill_id uuid REFERENCES skill(id), run_id uuid,
  owner_id uuid,                        -- findings: the skill's owner; signals: NULL (everyone with a skill on that uses the rule)
  subject text NOT NULL,                -- normalized: 'conversion_rate[demo]|route=/pricing|device=mobile'
  title text NOT NULL CHECK (length(title) <= 120),
  summary text NOT NULL CHECK (length(summary) <= 600),
  numbers jsonb NOT NULL,               -- {metric, value, baseline, change_pct, unit, currency, period, compare}
  evidence jsonb NOT NULL,              -- {spec, period, compare, computed_at, spec_hash}
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','expired')),
  first_seen_at timestamptz NOT NULL, last_seen_at timestamptz NOT NULL, occurrences int NOT NULL DEFAULT 1,
  expires_at timestamptz NOT NULL       -- signals: 14 days after last seen; findings: 12 months
);

CREATE UNIQUE INDEX insight_open ON insight (project_id, kind, coalesce(rule, skill_id::text), subject) WHERE status = 'open';

CREATE TABLE insight_state (insight_id uuid REFERENCES insight(id) ON DELETE CASCADE, member_id uuid,
  seen_at timestamptz, dismissed_at timestamptz, PRIMARY KEY (insight_id, member_id));

-- Project knowledge (§7.15)
CREATE TABLE project_instructions (project_id uuid PRIMARY KEY REFERENCES project(id), body text NOT NULL CHECK (length(body) <= 20000), updated_by uuid, updated_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE my_instructions      (project_id uuid REFERENCES project(id), member_id uuid NOT NULL, body text NOT NULL CHECK (length(body) <= 2000), PRIMARY KEY (project_id, member_id));

CREATE TABLE memory (
  id          uuid PRIMARY KEY,
  project_id  uuid NOT NULL REFERENCES project(id),
  grp         text NOT NULL DEFAULT 'business' CHECK (grp IN ('business','decisions','results')),
  body        text NOT NULL,
  origin      text NOT NULL CHECK (origin IN ('person','agent','declined_idea','insight')),
  created_by  uuid NOT NULL,                      -- the member; with origin 'agent', the member whose agent wrote it
  insight_id  uuid REFERENCES insight(id) ON DELETE SET NULL,   -- optional evidence (§7.9)
  valid_until date,                               -- optional; get_context leaves the note out after this day
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE idea (                               -- a member's agent's own ideas (A38); at most six per member
  id         uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES project(id),
  member_id  uuid NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('teach','build','watch','fix')),
  title      text NOT NULL,
  sub        text,                                -- the grey line
  thumb      text,
  conditions jsonb,
  message    text NOT NULL,                       -- what Copy puts on the clipboard
  created_at timestamptz NOT NULL DEFAULT now(),
  copied_at  timestamptz                          -- gone after 14 days or once copied
);

-- Connectors (A34) and our own call log
CREATE TABLE connector (
  id           uuid PRIMARY KEY,
  project_id   uuid NOT NULL REFERENCES project(id),
  kind         text NOT NULL,                     -- 'hubspot', 'linear', 'github', 'wix', 'cloudflare'…
  status       text NOT NULL CHECK (status IN ('connected','error','disconnected')),
  blocked      boolean NOT NULL DEFAULT false,
  connected_by uuid NOT NULL,                     -- an owner or admin
  connected_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, kind)
);

CREATE TABLE connector_credential (               -- encrypted per project; deleted on disconnect
  connector_id uuid PRIMARY KEY REFERENCES connector(id) ON DELETE CASCADE,
  secret_ref   text NOT NULL,                     -- secrets store; never sent to a model or a browser
  rotated_at   timestamptz
);

CREATE TABLE connector_activity (                 -- append-only for every role; 12 months
  id           uuid PRIMARY KEY,
  project_id   uuid NOT NULL REFERENCES project(id),
  connector_id uuid NOT NULL REFERENCES connector(id),
  member_id    uuid NOT NULL,                     -- who made the call through their agent
  action       text NOT NULL,                     -- the connector tool, e.g. 'create_issue'
  target       text,                              -- what it touched: an issue key, a page, a repo path
  result       text NOT NULL,                     -- ok, refused, failed
  at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE connector_rules (
  project_id     uuid PRIMARY KEY REFERENCES project(id),
  default_policy text NOT NULL DEFAULT 'allow_all' CHECK (default_policy IN ('allow_all','block_all'))
);

CREATE TABLE mcp_call_log (                       -- calls to our connector; 12 months; no argument values
  id         uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES project(id),
  member_id  uuid NOT NULL,
  tool       text NOT NULL,
  result     text NOT NULL,
  at         timestamptz NOT NULL DEFAULT now()
);

-- Postgres
CREATE TABLE cohort (
  project_id uuid NOT NULL REFERENCES project(id), key text NOT NULL, name text NOT NULL,
  definition jsonb NOT NULL,           -- {"properties":[...], "did":[{"event":"signup","within":"30d"}], "not_did":[...]}
  created_by uuid, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, key)
);
