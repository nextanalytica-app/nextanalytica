-- Which agent clients each member connected (BACKLOG E7.7, §16.28): the MCP `clientInfo` name and version from the
-- initialize handshake. M5 reads it to offer runner consent only from Claude Code; nothing else about the client is kept.
CREATE TABLE member_client (
  member_id   uuid NOT NULL REFERENCES member(id) ON DELETE CASCADE,
  client      text NOT NULL CHECK (length(client) BETWEEN 1 AND 100),
  version     text CHECK (version IS NULL OR length(version) <= 50),
  first_seen  timestamptz NOT NULL DEFAULT now(),
  last_seen   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, client)
);
