-- "Keep a longer history" (BACKLOG E12.4, §18 storage, D16, D17): no prices yet, so a pick is interest, not a plan.
-- One row per member and project: how long they'd like events kept. Nothing is charged and retention doesn't change.
CREATE TABLE keep_interest (
  project_id uuid NOT NULL REFERENCES project(id),
  member_id  uuid NOT NULL,
  days       int  NOT NULL CHECK (days IN (90, 365, 760)),
  at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, member_id)
);
ALTER TABLE keep_interest ENABLE ROW LEVEL SECURITY;
CREATE POLICY in_scope ON keep_interest TO app_api, connector, sync USING (project_id = ANY (na_scope())) WITH CHECK (project_id = ANY (na_scope()));
CREATE POLICY every_project ON keep_interest TO scheduler, retention USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE ON keep_interest TO app_api;
GRANT SELECT, DELETE ON keep_interest TO retention;
