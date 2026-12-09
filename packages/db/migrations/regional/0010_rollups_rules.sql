-- The Rollup job and the rule checks (DATA-ARCHITECTURE §7.4, §7.14; BACKLOG E10.5). Which of a project's days are
-- closed (rebuilt once, three hours after the project's midnight) and when its rules last ran on that day.
CREATE TABLE rollup_day (
  project_id uuid NOT NULL REFERENCES project(id),
  day        date NOT NULL,                       -- in the project's time zone
  closed_at  timestamptz,                         -- the closed day's rebuild
  rules_at   timestamptz,                         -- the rule checks that ran on it
  PRIMARY KEY (project_id, day)
);
ALTER TABLE rollup_day ENABLE ROW LEVEL SECURITY;
CREATE POLICY in_scope ON rollup_day TO app_api, connector, sync USING (project_id = ANY (na_scope())) WITH CHECK (project_id = ANY (na_scope()));
CREATE POLICY every_project ON rollup_day TO scheduler, retention USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE ON rollup_day TO scheduler;
GRANT SELECT, DELETE ON rollup_day TO retention;
-- the rules write signals: one open row per rule and subject, resolved when the rule stops firing, expired after 14 days
GRANT INSERT, UPDATE ON insight TO scheduler;
GRANT SELECT ON insight TO scheduler;
-- a time zone change in Tracking queues the rebuild of every kept day
GRANT INSERT ON job TO app_api;
