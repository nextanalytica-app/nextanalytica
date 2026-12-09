-- Sign in with Google, GitHub or Microsoft (BACKLOG E5.2): each sign-in in flight for ten minutes, found again by its
-- state when the provider sends the person back; the PKCE verifier and where to go after.
CREATE TABLE provider_signin (
  state_hash  text PRIMARY KEY,
  provider    text NOT NULL CHECK (provider IN ('google', 'github', 'microsoft')),
  verifier    text NOT NULL,
  next        text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, DELETE ON provider_signin TO app_api;
