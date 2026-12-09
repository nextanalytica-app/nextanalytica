-- OAuth for agents (BACKLOG E7.2, D9): our own authorization server on the global layer. An agent's client signs a
-- member in once; one connection serves the member's projects in every region. Secrets are never stored, only their
-- SHA-256: client secrets, sign-in links, codes, access and refresh tokens.

-- A client: registered by DCR, or known by its client id metadata document (CIMD, an https client_id we fetch).
CREATE TABLE oauth_client (
  client_id          text PRIMARY KEY,
  kind               text NOT NULL CHECK (kind IN ('dcr','cimd')),
  metadata           jsonb NOT NULL,                  -- RFC 7591 fields: client_name, redirect_uris, grant_types, ...
  client_secret_hash text,                            -- confidential DCR clients only
  created_at         timestamptz NOT NULL DEFAULT now(),
  fetched_at         timestamptz                      -- CIMD: when the document was last fetched (refetched after a day)
);

-- An authorization in progress: the client's request, waiting for the member to sign in and allow it.
CREATE TABLE oauth_request (
  id         uuid PRIMARY KEY,
  client_id  text NOT NULL REFERENCES oauth_client(client_id) ON DELETE CASCADE,
  params     jsonb NOT NULL,                          -- redirect_uri, state, scopes, code_challenge, resource
  member_id  uuid REFERENCES member(id),              -- set once signed in
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL                     -- 15 minutes
);

-- A one-time sign-in link sent by email; the request it continues, if any.
CREATE TABLE signin_link (
  token_hash text PRIMARY KEY,
  email      text NOT NULL,
  request_id uuid REFERENCES oauth_request(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,                    -- 15 minutes
  used_at    timestamptz
);

CREATE TABLE oauth_code (
  code_hash      text PRIMARY KEY,
  client_id      text NOT NULL REFERENCES oauth_client(client_id) ON DELETE CASCADE,
  member_id      uuid NOT NULL REFERENCES member(id),
  redirect_uri   text NOT NULL,
  code_challenge text NOT NULL,
  scopes         text[] NOT NULL DEFAULT '{}',
  resource       text,
  expires_at     timestamptz NOT NULL,                -- 5 minutes
  used_at        timestamptz
);

-- Access and refresh tokens. A refresh token rotates on every use; tokens issued from one sign-in share a family, and
-- a refresh token used twice revokes its whole family (a stolen token is caught on its first replay).
CREATE TABLE oauth_token (
  id         uuid PRIMARY KEY,
  family     uuid NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('access','refresh')),
  token_hash text UNIQUE NOT NULL,
  client_id  text NOT NULL REFERENCES oauth_client(client_id) ON DELETE CASCADE,
  member_id  uuid NOT NULL REFERENCES member(id) ON DELETE CASCADE,
  scopes     text[] NOT NULL DEFAULT '{}',
  resource   text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,                    -- access 1 hour, refresh 60 days
  used_at    timestamptz,                             -- a refresh token's one use
  revoked_at timestamptz
);
CREATE INDEX oauth_token_family ON oauth_token (family);
CREATE INDEX oauth_token_member ON oauth_token (member_id) WHERE revoked_at IS NULL;
