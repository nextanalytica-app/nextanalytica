-- Apps in a project (mobile apps, part 1): an iOS or Android app registered by its id, verified by its first release
-- batch. Scoped and granted as project_domain; the setup note's source also allows 'app'.
CREATE TABLE project_app (
  id          uuid PRIMARY KEY,
  project_id  uuid NOT NULL REFERENCES project(id),
  platform    text NOT NULL CHECK (platform IN ('ios','android')),
  app_id      text NOT NULL,
  verified_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, platform, app_id)
);
-- an app's host in signals is its id in lower case, so ids that differ only by case are one app
CREATE UNIQUE INDEX project_app_lower ON project_app (project_id, platform, lower(app_id));
ALTER TABLE project_app ENABLE ROW LEVEL SECURITY;
CREATE POLICY in_scope ON project_app TO app_api, connector, sync USING (project_id = ANY (na_scope())) WITH CHECK (project_id = ANY (na_scope()));
CREATE POLICY every_project ON project_app TO scheduler, retention USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON project_app TO app_api;
GRANT SELECT ON project_app TO connector;
GRANT SELECT, DELETE ON project_app TO retention;

ALTER TABLE setup_seen DROP CONSTRAINT setup_seen_source_check;
ALTER TABLE setup_seen ADD CONSTRAINT setup_seen_source_check CHECK (source IN ('browser','server','check','app'));
