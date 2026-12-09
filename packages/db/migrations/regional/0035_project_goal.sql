-- The project's one main goal (spec 2026-11-26 dashboard retrospective): what the person wants from the site, in their
-- own words ("more bookings for a consultation"), with an optional date. Not an event: conversions stay as they are.
-- set_goal replaces it; get_context and get_dashboard's report show it.
CREATE TABLE project_goal (
  project_id uuid PRIMARY KEY REFERENCES project(id),
  body       text NOT NULL CHECK (length(body) BETWEEN 1 AND 300),
  by_date    date,
  set_by     uuid NOT NULL,                       -- the member; their agent set it through set_goal
  set_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE project_goal ENABLE ROW LEVEL SECURITY;
CREATE POLICY in_scope ON project_goal TO app_api, connector, sync USING (project_id = ANY (na_scope())) WITH CHECK (project_id = ANY (na_scope()));
CREATE POLICY every_project ON project_goal TO scheduler, retention USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON project_goal TO app_api;
GRANT SELECT, INSERT, UPDATE ON project_goal TO connector;
GRANT SELECT, DELETE ON project_goal TO retention;
