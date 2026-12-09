-- Connector sign-ins (BACKLOG E11.2): our client registration at each authorization server (registered once, no
-- secret: public clients with PKCE), and each sign-in in flight for ten minutes, found again by its state when the
-- tool sends the person back to /api/connectors/callback.
CREATE TABLE mcp_client (
  auth_server text PRIMARY KEY,
  client      jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE connector_signin (
  state_hash   text PRIMARY KEY,
  project_id   uuid NOT NULL REFERENCES project_registry(project_id) ON DELETE CASCADE,
  connector_id uuid NOT NULL,
  member_id    uuid NOT NULL REFERENCES member(id),
  server       text NOT NULL,
  auth_server  text NOT NULL,
  client_id    text NOT NULL,
  verifier     text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
