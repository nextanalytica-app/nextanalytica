-- The runner (BACKLOG E10, DATA-ARCHITECTURE §5, §10.2) and the secrets store it needs (E2.6, §4 Secrets store).

-- Secrets: envelope encryption. Each project has a data key, kept wrapped by the master key (KMS in production, an
-- environment key locally); each secret is sealed with its project's data key. Nothing here is readable without the
-- master key, and only the services that must decrypt can read a sealed value (§12 Secrets).
CREATE TABLE project_key (
  project_id  uuid PRIMARY KEY REFERENCES project(id),
  wrapped     bytea NOT NULL,                     -- the data key, sealed with the master key
  key_version int NOT NULL DEFAULT 1,             -- which master key sealed it, for rotation
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE secret (
  id         uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES project(id),
  kind       text NOT NULL CHECK (kind IN ('routine_token', 'source_token', 'connector_token')),
  sealed     bytea NOT NULL,                      -- iv, tag and ciphertext under the project's data key
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Runs: the setup's test run has no skill; when the run started and last called a tool, for the watchdog (§10.2).
ALTER TABLE run ALTER COLUMN skill_id DROP NOT NULL;
ALTER TABLE run ADD COLUMN test boolean NOT NULL DEFAULT false;
ALTER TABLE run ADD COLUMN started_at timestamptz;
ALTER TABLE run ADD COLUMN last_call_at timestamptz;
ALTER TABLE run ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE run ADD CONSTRAINT run_skill_or_test CHECK (test OR skill_id IS NOT NULL);
CREATE INDEX run_open ON run (status, fired_at) WHERE status IN ('queued', 'fired', 'running', 'stalled');
CREATE INDEX run_runner_recent ON run (runner_member_id, fired_at);
-- The routine's fire address: the trig_ id is in it (`runner.routine_id`); when the runner was last checked.
ALTER TABLE runner ADD COLUMN failed_reason text;

-- A ticket comes back from the runner's routine with nothing else: the one lookup by ticket, for the MCP server.
CREATE FUNCTION run_by_ticket(t text) RETURNS TABLE (id uuid, project_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT id, project_id FROM run WHERE ticket = t
$$;
REVOKE ALL ON FUNCTION run_by_ticket(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION run_by_ticket(text) TO connector;

-- Row-level security on the two new tables, as on every project table (0006).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['project_key', 'secret'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY in_scope ON %I TO app_api, connector, sync USING (project_id = ANY (na_scope())) WITH CHECK (project_id = ANY (na_scope()))', t);
    EXECUTE format('CREATE POLICY every_project ON %I TO scheduler, retention USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;

-- The App API seals a pasted token but can never read one back: it may read the wrapped data key (useless without
-- the master key) and write sealed values, never select them.
GRANT SELECT, INSERT ON project_key TO app_api;
GRANT INSERT ON secret TO app_api;
GRANT SELECT (id, project_id, kind, created_at), DELETE ON secret TO app_api;
GRANT INSERT, UPDATE ON run TO app_api;                -- the setup's test run
-- The scheduler opens a routine token for one fire, writes runs and marks a runner that failed.
GRANT SELECT ON project_key, secret TO scheduler;
GRANT UPDATE ON runner TO scheduler;
GRANT SELECT ON runner TO scheduler;
-- The MCP server: a finished test run marks the runner as working.
GRANT UPDATE (status, last_seen_at, failed_reason) ON runner TO connector;
-- Retention deletes them with the project.
GRANT SELECT, DELETE ON project_key, secret TO retention;
