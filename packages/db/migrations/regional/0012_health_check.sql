-- The tag check (BACKLOG E4.2; DATA-ARCHITECTURE A21, §7.16): the last reading of each domain's home page, from
-- "Check now" and the daily pass. Kept here, next to the project, rather than in ClickHouse: one row per domain.
CREATE TABLE health_check (
  project_id  uuid NOT NULL REFERENCES project(id),
  domain      text NOT NULL,
  checked_at  timestamptz NOT NULL DEFAULT now(),
  reachable   boolean NOT NULL,
  tag_in_html boolean NOT NULL,
  key_ok      boolean NOT NULL,
  csp_fixes   text[] NOT NULL DEFAULT '{}',          -- the CSP lines the site must add; empty when it lets the tag in
  error       text CHECK (error IS NULL OR length(error) <= 300),
  PRIMARY KEY (project_id, domain)
);
ALTER TABLE health_check ENABLE ROW LEVEL SECURITY;
CREATE POLICY in_scope ON health_check TO app_api, connector, sync USING (project_id = ANY (na_scope())) WITH CHECK (project_id = ANY (na_scope()));
CREATE POLICY every_project ON health_check TO scheduler, retention USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE ON health_check TO app_api, scheduler;
GRANT SELECT ON health_check TO connector;
GRANT SELECT, DELETE ON health_check TO retention;
