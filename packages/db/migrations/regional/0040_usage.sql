-- Events per project per month (billing design 2026-11-30, "Over the limit"): counted hourly by the worker from
-- ClickHouse `events`, the same count the `project_sends_a_lot` alert makes per day. Free's limit is soft in beta: an
-- over-limit project keeps every event; the Plan section shows a notice and the watchdog tells the owner.
CREATE TABLE project_usage (
  project_id uuid NOT NULL REFERENCES project(id),
  month      date NOT NULL,                       -- the month's first day, in the project's time zone (the events' day)
  events     bigint NOT NULL,
  free_over  boolean NOT NULL DEFAULT false,      -- on Free and over its limit when counted (the watchdog's alert)
  counted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, month)
);
ALTER TABLE project_usage ENABLE ROW LEVEL SECURITY;
CREATE POLICY in_scope ON project_usage TO app_api, connector, sync USING (project_id = ANY (na_scope())) WITH CHECK (project_id = ANY (na_scope()));
CREATE POLICY every_project ON project_usage TO scheduler, retention USING (true) WITH CHECK (true);
GRANT SELECT ON project_usage TO app_api, connector;
GRANT SELECT, INSERT, UPDATE ON project_usage TO scheduler;
GRANT SELECT, DELETE ON project_usage TO retention;
