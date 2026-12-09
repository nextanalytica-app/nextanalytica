-- Agent keys: a person's own key for coding agents that connect with a command instead of the browser sign-in (Claude
-- Code, Cursor, Codex). The same access as that person, never more; kept only as a hash with its last four characters to
-- tell keys apart; 90 days; revocable in Access. The browser sign-in (OAuth) stays the way for the Claude app.
CREATE TABLE agent_key (
  id           uuid PRIMARY KEY,
  member_id    uuid NOT NULL REFERENCES member(id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  key_hash     text NOT NULL UNIQUE,
  hint         text NOT NULL CHECK (length(hint) = 4),
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  last_used_at timestamptz,
  revoked_at   timestamptz
);
CREATE INDEX agent_key_member ON agent_key (member_id);

-- the App API makes, lists and revokes them; the MCP server only finds a key and notes when it was last used
GRANT SELECT, INSERT, UPDATE, DELETE ON agent_key TO app_api;
GRANT SELECT ON agent_key TO connector;
GRANT UPDATE (last_used_at) ON agent_key TO connector;
