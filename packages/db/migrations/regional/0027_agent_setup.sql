-- The agent sets a project up by itself (spec 2026-11-18): a project may exist before it has a domain, so it gets a
-- name; it is live once real use is confirmed (live_at); the setup notes what the tag and the server have been seen
-- sending, kept apart from the stored events.
ALTER TABLE project ADD COLUMN name text, ADD COLUMN live_at timestamptz;
-- an existing project is live if any of its domains is verified or it was given a server key: otherwise the edge would
-- stop storing for a customer whose main domain is pending but an extra one, or the server, already sends real data
UPDATE project SET name = domain, live_at = COALESCE(verified_at,
  (SELECT min(d.verified_at) FROM project_domain d WHERE d.project_id = project.id), server_key_at);
ALTER TABLE project ALTER COLUMN name SET NOT NULL, ALTER COLUMN domain DROP NOT NULL;
-- until every writer sends a name (the App API's create comes later), an insert without one is named by its domain
CREATE FUNCTION project_default_name() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.name := COALESCE(NEW.name, NEW.domain); RETURN NEW; END $$;
CREATE TRIGGER project_default_name BEFORE INSERT ON project FOR EACH ROW EXECUTE FUNCTION project_default_name();

CREATE TABLE setup_seen (
  project_id    uuid NOT NULL REFERENCES project(id),
  host          text NOT NULL,
  source        text NOT NULL CHECK (source IN ('browser','server','check')),
  kinds         text[] NOT NULL DEFAULT '{}',
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, host, source)
);
ALTER TABLE setup_seen ENABLE ROW LEVEL SECURITY;
CREATE POLICY in_scope ON setup_seen TO app_api, connector, sync USING (project_id = ANY (na_scope())) WITH CHECK (project_id = ANY (na_scope()));
CREATE POLICY every_project ON setup_seen TO scheduler, retention USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON setup_seen TO app_api;
GRANT SELECT ON setup_seen TO connector;
GRANT SELECT, DELETE ON setup_seen TO retention;
