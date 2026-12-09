-- The agent's eyes (spec 2026-11-18): what a development host's page did wrong (errors, failing requests, statuses,
-- slow vitals), kept 48 hours and 200 rows a project in Postgres only, never in ClickHouse; and the release markers
-- an agent sets when it deploys.
CREATE TABLE dev_signal (
  project_id    uuid NOT NULL REFERENCES project(id),
  host          text NOT NULL,
  path          text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('error','request','status','vital')),
  text          text NOT NULL,
  count         int NOT NULL DEFAULT 1,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, host, path, kind, text)
);
ALTER TABLE dev_signal ENABLE ROW LEVEL SECURITY;
CREATE POLICY in_scope ON dev_signal TO app_api, connector, sync USING (project_id = ANY (na_scope())) WITH CHECK (project_id = ANY (na_scope()));
CREATE POLICY every_project ON dev_signal TO scheduler, retention USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON dev_signal TO app_api;
GRANT SELECT ON dev_signal TO connector;
GRANT SELECT, DELETE ON dev_signal TO retention;

CREATE TABLE release_marker (
  id         uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES project(id),
  release    text,
  at         timestamptz NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX release_marker_project_at ON release_marker (project_id, at);
ALTER TABLE release_marker ENABLE ROW LEVEL SECURITY;
CREATE POLICY in_scope ON release_marker TO app_api, connector, sync USING (project_id = ANY (na_scope())) WITH CHECK (project_id = ANY (na_scope()));
CREATE POLICY every_project ON release_marker TO scheduler, retention USING (true) WITH CHECK (true);
GRANT SELECT, INSERT ON release_marker TO app_api;
GRANT SELECT ON release_marker TO connector;
GRANT SELECT, DELETE ON release_marker TO retention; -- a deleted project's markers go with it
