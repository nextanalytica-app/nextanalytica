-- Row-level security and one role per service (BACKLOG E2.5, DATA-ARCHITECTURE §7.1 rules, §12 Database roles).
--
-- Every project table is guarded twice: each query names its project, and Postgres itself shows a service only the
-- projects its transaction is scoped to. A service scopes a transaction with
--   SELECT set_config('na.projects', '{<project id>,...}', true)
-- (`scoped()` in packages/db does it), and sees nothing at all without it. The scheduler and retention jobs work across
-- projects by nature, so their policy is every project; what they may touch is limited by their grants instead.
--
-- The roles here can't sign in. Each environment gives them a login once (locally the migrate script does it with the
-- dev password): ALTER ROLE app_api LOGIN PASSWORD '...'. The migration owner keeps owning the tables and is not bound
-- by these policies; no service connects as it.

-- project_id on the two tables that only had it through their parent row
ALTER TABLE insight_state ADD COLUMN project_id uuid REFERENCES project(id);
UPDATE insight_state s SET project_id = i.project_id FROM insight i WHERE i.id = s.insight_id;
ALTER TABLE insight_state ALTER COLUMN project_id SET NOT NULL;
ALTER TABLE connector_credential ADD COLUMN project_id uuid REFERENCES project(id);
UPDATE connector_credential c SET project_id = k.project_id FROM connector k WHERE k.id = c.connector_id;
ALTER TABLE connector_credential ALTER COLUMN project_id SET NOT NULL;
ALTER TABLE source_sync ADD CONSTRAINT source_sync_project FOREIGN KEY (project_id) REFERENCES project(id);

-- The roles. A role belongs to the whole server, and both regions may share one locally, so each is made only once.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['app_api', 'connector', 'scheduler', 'sync', 'retention'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('CREATE ROLE %I NOLOGIN', r); END IF;
  END LOOP;
END $$;

-- Query limits (§12 Threats, query builder row): the agent's and the screens' roles stop a runaway query.
ALTER ROLE connector SET statement_timeout = '10s';
ALTER ROLE connector SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE connector SET work_mem = '16MB';
ALTER ROLE app_api SET statement_timeout = '15s';
ALTER ROLE app_api SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE sync SET statement_timeout = '60s';
ALTER ROLE scheduler SET statement_timeout = '60s';
ALTER ROLE retention SET idle_in_transaction_session_timeout = '5min';

-- The projects this transaction is scoped to; none when nothing was set.
CREATE FUNCTION na_scope() RETURNS uuid[] LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT coalesce(nullif(current_setting('na.projects', true), ''), '{}')::uuid[]
$$;

-- The one lookup that doesn't start from a project id: the edge reports a tag key it saw on a page (§7.16 step 3).
-- It answers with the project and its main domain only.
CREATE FUNCTION project_by_key(k text) RETURNS TABLE (id uuid, domain text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT id, domain FROM project WHERE pixel_key = k AND deleted_at IS NULL
$$;
REVOKE ALL ON FUNCTION project_by_key(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION project_by_key(text) TO app_api;

-- The policies: on every table with a project_id, the scoped roles see their scope, the cross-project jobs see all.
ALTER TABLE project ENABLE ROW LEVEL SECURITY;
CREATE POLICY in_scope ON project TO app_api, connector, sync USING (id = ANY (na_scope())) WITH CHECK (id = ANY (na_scope()));
CREATE POLICY every_project ON project TO scheduler, retention USING (true) WITH CHECK (true);
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables x USING (table_schema, table_name)
           WHERE c.table_schema = 'public' AND c.column_name = 'project_id' AND x.table_type = 'BASE TABLE' ORDER BY 1 LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY in_scope ON %I TO app_api, connector, sync USING (project_id = ANY (na_scope())) WITH CHECK (project_id = ANY (na_scope()))', t);
    EXECUTE format('CREATE POLICY every_project ON %I TO scheduler, retention USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;

GRANT USAGE ON SCHEMA public TO app_api, connector, scheduler, sync, retention;

-- app_api: what the screens show and do, each change checked against the person's role by the API (§12 People's roles).
-- No credentials: connector_credential is out of its reach.
GRANT SELECT, INSERT, UPDATE, DELETE ON project, project_domain, source, campaign_link, conversion_def, timeline_event,
  skill, skill_on, skill_schedule, runner_consent, runner, project_instructions, my_instructions, memory, idea, connector,
  connector_rules, cohort, insight_state TO app_api;
GRANT SELECT ON source_sync, run, insight, connector_activity, mcp_call_log TO app_api;

-- connector: the MCP server, for the member's agent. Reads the project; writes only what the tools write (§8.1);
-- its own logs are insert-only. No settings, no credentials.
GRANT SELECT ON project, project_domain, source, source_sync, campaign_link, conversion_def, timeline_event, skill,
  skill_on, skill_schedule, runner_consent, runner, run, insight, insight_state, project_instructions, my_instructions,
  memory, idea, connector, connector_rules, cohort, connector_activity, mcp_call_log TO connector;
GRANT INSERT ON timeline_event, memory, insight, insight_state, campaign_link, conversion_def, cohort, runner_consent,
  idea, connector_activity, mcp_call_log TO connector;
GRANT UPDATE ON insight, insight_state, campaign_link, cohort, runner_consent, run TO connector;
GRANT DELETE ON conversion_def, idea TO connector;

-- scheduler: the region's queue, the schedules and runs, saved cohorts counted again.
GRANT SELECT, INSERT, UPDATE, DELETE ON job, job_lease, job_schedule TO scheduler;
GRANT SELECT ON project, skill, skill_on, skill_schedule, runner_consent, runner, conversion_def, cohort TO scheduler;
GRANT INSERT, UPDATE ON run TO scheduler;
GRANT UPDATE ON cohort, skill_schedule TO scheduler;

-- sync: a source's own freshness and the campaigns it learned; never a token.
GRANT SELECT ON project, source, source_sync, campaign_link TO sync;
GRANT UPDATE (status) ON source TO sync;
GRANT INSERT, UPDATE ON source_sync, campaign_link TO sync;

-- retention: reads and deletes a project's rows everywhere, marks it purged, keeps the ledger.
GRANT SELECT, DELETE ON project, project_domain, source, source_sync, campaign_link, conversion_def, timeline_event, skill,
  skill_on, skill_schedule, runner_consent, runner, run, insight, insight_state, project_instructions, my_instructions,
  memory, idea, connector, connector_credential, connector_activity, connector_rules, mcp_call_log, cohort TO retention;
GRANT UPDATE (purged_at) ON project TO retention;
GRANT SELECT, INSERT, UPDATE ON deletion_ledger TO retention;
