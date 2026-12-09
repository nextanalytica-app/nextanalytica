-- Agentic steering, approvals (spec 2026-11-20 agentic-steering §4, §2 TAINTED_EGRESS). A suspicious but not hostile
-- call waits for a person's yes instead of spending the connection's budget: the project's owners and admins get an
-- email and a card, and Allow writes a grant for 15 minutes. No answer in 30 minutes: the request lapses and nothing
-- is frozen. A row holds the tool, the arguments' hash and a count, and for a connector call the connector and action
-- as the team set them up (only when the action is one the connector offers): never an argument value. Kept 90 days,
-- like steering_event (the worker's purge_steering).

CREATE TABLE steering_approval (
  id              uuid PRIMARY KEY,
  connection_kind text NOT NULL CHECK (connection_kind IN ('agent_key', 'oauth_family', 'dev')),
  connection_id   uuid NOT NULL,
  member_id       uuid NOT NULL,          -- the agent's member
  project_id      uuid NOT NULL,          -- a grant covers this project only
  violation       text NOT NULL,          -- and this rule only
  tool            text NOT NULL,
  args_hash       text,                   -- TAINTED_EGRESS: a grant covers only the call with these arguments
  connector_id    uuid,                   -- TAINTED_EGRESS: the project's connector row (regional), its name and the
  connector_name  text,                   -- action, so the person answering sees what would run
  action          text,
  people          int NOT NULL DEFAULT 0, -- people read in the last hour when it was asked, for BULK_PEOPLE_READ's words
  asked_at        timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,   -- asked_at + 30 minutes: unanswered after, it lapses
  notified_at     timestamptz,            -- the owners and admins were emailed
  answered_at     timestamptz,
  answered_by     uuid,
  outcome         text CHECK (outcome IN ('allowed', 'frozen')),
  allowed_until   timestamptz             -- the grant: answered_at + 15 minutes
);
CREATE INDEX steering_approval_latest ON steering_approval (connection_kind, connection_id, project_id, violation, asked_at DESC);
CREATE INDEX steering_approval_project ON steering_approval (project_id, asked_at DESC);

-- a call that waits for a yes is recorded as awaiting
ALTER TABLE connection_call DROP CONSTRAINT connection_call_result_check;
ALTER TABLE connection_call ADD CONSTRAINT connection_call_result_check
  CHECK (result IN ('ok', 'error', 'refused', 'steered', 'frozen', 'awaiting'));

-- the new rule's shadow week counts from this deploy
INSERT INTO steering_rule_since (rule) VALUES ('TAINTED_EGRESS');

-- the MCP server asks and reads the answer
GRANT SELECT, INSERT ON steering_approval TO connector;
-- the App API shows a request and answers it; Freeze this agent opens an incident and freezes the connection itself
GRANT SELECT, UPDATE (answered_at, answered_by, outcome, allowed_until) ON steering_approval TO app_api;
GRANT INSERT ON incident, connection_freeze TO app_api;
-- the worker emails the owners and admins, and deletes old requests
GRANT SELECT, DELETE, UPDATE (notified_at) ON steering_approval TO scheduler;
