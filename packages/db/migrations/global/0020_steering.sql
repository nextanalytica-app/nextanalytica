-- Agentic steering (spec 2026-11-20 agentic-steering §3). A connection is an agent key, an OAuth sign-in's refresh
-- family, or a local development token; never a key or a token itself. The tables hold hashes, counts and tool names:
-- no argument value, key, token or data value is ever stored here. A connection spans regions, so they live on the
-- global layer. connection_call keeps 30 days, steering_event 90, connection_client until its connection is quiet for 30
-- (the worker's purge_steering); freezes and incidents stay.

-- every call of a connection, allowed or not: what the yellow detectors count and the incident snapshot shows
CREATE TABLE connection_call (
  id              uuid PRIMARY KEY,
  connection_kind text NOT NULL CHECK (connection_kind IN ('agent_key', 'oauth_family', 'dev')),
  connection_id   uuid NOT NULL,
  member_id       uuid NOT NULL,
  project_id      uuid,
  tool            text NOT NULL,
  result          text NOT NULL CHECK (result IN ('ok', 'error', 'refused', 'steered', 'frozen')),
  args_hash       text,
  shape_hash      text,
  people          int NOT NULL DEFAULT 0,
  at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX connection_call_window ON connection_call (connection_kind, connection_id, at DESC);

-- one row per steering answer; enforced = false is a shadow rule saying what it would have done
CREATE TABLE steering_event (
  id              uuid PRIMARY KEY,
  connection_kind text NOT NULL CHECK (connection_kind IN ('agent_key', 'oauth_family', 'dev')),
  connection_id   uuid NOT NULL,
  member_id       uuid NOT NULL,
  project_id      uuid,
  tool            text NOT NULL,
  violation       text NOT NULL,
  lane            text NOT NULL CHECK (lane IN ('green', 'yellow')),
  enforced        boolean NOT NULL,
  args_hash       text,
  at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX steering_event_window ON steering_event (connection_kind, connection_id, at DESC);

-- each client and version a connection said it was at initialize (a tool call's request doesn't carry it); an upgrade on
-- the same connection is a row of its own, so a new major version gets its first day in shadow too
CREATE TABLE connection_client (
  connection_kind text NOT NULL CHECK (connection_kind IN ('agent_key', 'oauth_family', 'dev')),
  connection_id   uuid NOT NULL,
  member_id       uuid NOT NULL,
  client          text NOT NULL,
  version         text NOT NULL DEFAULT '',
  first_seen      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (connection_kind, connection_id, client, version)
);
CREATE INDEX connection_client_member ON connection_client (member_id, client);

-- a project's choice per rule; no row = the rule's default (shadow for its first week, then enforce)
CREATE TABLE steering_rule_state (
  project_id uuid NOT NULL,
  rule       text NOT NULL,
  state      text NOT NULL CHECK (state IN ('shadow', 'enforce', 'off')),
  since      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, rule)
);

-- when each rule was deployed: a yellow rule is in shadow for its first 7 days from here (a new rule's migration adds its row)
CREATE TABLE steering_rule_since (
  rule  text PRIMARY KEY,
  since timestamptz NOT NULL DEFAULT now()
);
INSERT INTO steering_rule_since (rule) VALUES
  ('WRITE_ON_READ'), ('ROLE_DENIED'), ('BULK_PEOPLE_READ'), ('PEOPLE_SWEEP'), ('REPEAT_LOOP'), ('ARGUMENT_ANOMALY');

-- a freeze, from the third enforced steering answer in 30 minutes until a person releases or revokes
CREATE TABLE incident (
  id              uuid PRIMARY KEY,
  seq             bigint GENERATED ALWAYS AS IDENTITY UNIQUE,  -- the chain's order: written under one lock, never a tie
  connection_kind text NOT NULL CHECK (connection_kind IN ('agent_key', 'oauth_family', 'dev')),
  connection_id   uuid NOT NULL,
  member_id       uuid NOT NULL,
  client          text,
  version         text,
  violation       text NOT NULL,
  projects        uuid[] NOT NULL,      -- every project in the snapshot: their owners and admins see it
  violation_projects uuid[] NOT NULL DEFAULT '{}', -- where the steering happened: their owners and admins release or revoke
  snapshot        jsonb NOT NULL,       -- the last 50 calls: time, tool, project, result, args hash; no values
  hash            text NOT NULL,        -- sha256(prev_hash || canonical snapshot): an edited incident shows
  prev_hash       text,
  opened_at       timestamptz NOT NULL DEFAULT now(),
  closed_at       timestamptz,
  closed_by       uuid,
  outcome         text CHECK (outcome IN ('released', 'revoked'))
);
CREATE INDEX incident_connection ON incident (connection_kind, connection_id);
CREATE INDEX incident_projects ON incident USING gin (projects);

CREATE TABLE connection_freeze (
  connection_kind text NOT NULL CHECK (connection_kind IN ('agent_key', 'oauth_family', 'dev')),
  connection_id   uuid NOT NULL,
  member_id       uuid NOT NULL,
  incident_id     uuid NOT NULL REFERENCES incident(id),
  frozen_at       timestamptz NOT NULL DEFAULT now(),
  released_at     timestamptz,          -- when a person released it (the budget counts afresh from here)
  released_until  timestamptz,          -- set for "Release for 15 minutes": frozen again once it passes; null = for good
  released_by     uuid,
  PRIMARY KEY (connection_kind, connection_id)
);

-- the MCP server records calls and steering, freezes and opens incidents; reads rule states
GRANT SELECT, INSERT ON connection_call, steering_event, connection_client, incident TO connector;
GRANT SELECT, INSERT, UPDATE ON connection_freeze TO connector;
GRANT SELECT ON steering_rule_state, steering_rule_since TO connector;
-- the App API shows incidents, releases and revokes, switches rules
GRANT SELECT ON connection_call, steering_event, connection_client TO app_api;
GRANT SELECT, UPDATE ON incident, connection_freeze TO app_api;
GRANT SELECT, INSERT, UPDATE ON steering_rule_state TO app_api;
GRANT SELECT ON steering_rule_since TO app_api;
GRANT UPDATE (revoked_at) ON oauth_token TO app_api;
-- the worker deletes old records
GRANT SELECT, DELETE ON connection_call, steering_event, connection_client TO scheduler;
