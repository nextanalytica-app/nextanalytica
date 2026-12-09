-- The self-host's capture key-value store (apps/edge/src/kv-pg.ts): what the Worker keeps in Cloudflare's KV (the project
-- key list, the day's salt, the bot ranges), kept in one table when capture runs on the customer's own server. Empty and
-- unused on our cloud, where the Worker's KV holds the keys. Only the `capture` role reaches it.
CREATE TABLE edge_kv (
  key         text PRIMARY KEY,
  value       text NOT NULL,
  expires_at  timestamptz              -- NULL: never expires
);
CREATE INDEX edge_kv_expires ON edge_kv (expires_at) WHERE expires_at IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'capture') THEN CREATE ROLE capture NOLOGIN; END IF;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON edge_kv TO capture;
ALTER ROLE capture SET statement_timeout = '5s';
