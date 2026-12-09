-- The erasure ledger (BACKLOG E13.3, §7.18): each visitor erased on request, kept in Postgres past the ClickHouse
-- `erasures` row (45 days), so erasures can be applied again after a restore from a backup. It holds no personal data:
-- the person's id (random, ours) and the SHA-256 of each id they had, salted with the project id.
CREATE TABLE erasure_ledger (
  id            uuid PRIMARY KEY,
  project_id    uuid NOT NULL REFERENCES project(id),
  person_id     uuid NOT NULL,
  id_hashes     text[] NOT NULL DEFAULT '{}',
  via           text NOT NULL CHECK (via IN ('agent', 'support')),
  requested_by  uuid,                                  -- the member whose agent asked; null for support
  requested_at  timestamptz NOT NULL DEFAULT now(),
  purged_at     timestamptz,                           -- storage cleaned by purge_people
  UNIQUE (project_id, person_id)
);
ALTER TABLE erasure_ledger ENABLE ROW LEVEL SECURITY;
CREATE POLICY in_scope ON erasure_ledger TO app_api, connector, sync USING (project_id = ANY (na_scope())) WITH CHECK (project_id = ANY (na_scope()));
CREATE POLICY every_project ON erasure_ledger TO scheduler, retention USING (true) WITH CHECK (true);
GRANT SELECT, INSERT ON erasure_ledger TO connector;
GRANT SELECT, UPDATE, DELETE ON erasure_ledger TO retention;
