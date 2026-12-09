-- The skills plugin for coding agents (BACKLOG E9.5, §8.1): each member's skills on a project as a git repository,
-- one commit per change on top of the last, so `git pull` and Claude Code's marketplace updates move forward.
CREATE TABLE skills_repo (
  project_id uuid NOT NULL REFERENCES project(id),
  member_id  uuid NOT NULL,
  head       char(40) NOT NULL,
  tree       char(40) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, member_id)
);
CREATE TABLE skills_object (
  project_id uuid NOT NULL REFERENCES project(id),
  member_id  uuid NOT NULL,
  sha        char(40) NOT NULL,
  data       bytea NOT NULL,                          -- the zlib-deflated loose object, as git serves it
  PRIMARY KEY (project_id, member_id, sha)
);
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['skills_repo', 'skills_object'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY in_scope ON %I TO app_api, connector, sync USING (project_id = ANY (na_scope())) WITH CHECK (project_id = ANY (na_scope()))', t);
    EXECUTE format('CREATE POLICY every_project ON %I TO scheduler, retention USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON skills_repo, skills_object TO connector;
GRANT SELECT, DELETE ON skills_repo, skills_object TO retention;
