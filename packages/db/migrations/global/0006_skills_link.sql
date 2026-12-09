-- The skills plugin's address (BACKLOG E9.5): a secret link per member and project, made by their agent through the
-- MCP server (get_skills_plugin), so git and Claude Code can read the skills without a sign-in of their own. Only its
-- hash is kept; a new link revokes the old one; it stops working the moment the member leaves the project.
CREATE TABLE skills_link (
  token_hash text PRIMARY KEY,
  member_id  uuid NOT NULL REFERENCES member(id),
  project_id uuid NOT NULL REFERENCES project_registry(project_id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE INDEX skills_link_member ON skills_link (member_id, project_id) WHERE revoked_at IS NULL;
