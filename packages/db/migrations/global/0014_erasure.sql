-- Each visitor erased on request, kept on the global layer too (security audit 2026-11-18): a region restored from a
-- backup brings back its own erasure ledger as it was then, so after-restore takes the erasures from here, which the
-- restore leaves alone. Our random person id only, as in the regional ledger (regional 0019); nothing the site sent.
CREATE TABLE erasure (
  project_id uuid NOT NULL,
  person_id  uuid NOT NULL,
  at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, person_id)
);

-- written wherever the regional ledger is: the MCP server (forget_person); read only by support's after-restore
GRANT INSERT ON erasure TO connector, app_api;
