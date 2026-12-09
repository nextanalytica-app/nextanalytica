-- The region's last rollup pass (apps/worker/src/rollups.ts): when it started and finished, how many projects it went
-- over and how many failed. One row; the worker's /metrics reads it (na_rollup_pass_seconds, na_rollup_failed).
CREATE TABLE rollup_pass (
  one         boolean PRIMARY KEY DEFAULT true CHECK (one),
  started_at  timestamptz NOT NULL,
  finished_at timestamptz,                       -- null while a pass runs, or after one that died
  projects    integer NOT NULL DEFAULT 0,
  failed      integer NOT NULL DEFAULT 0         -- of the last finished pass
);
GRANT SELECT, INSERT, UPDATE ON rollup_pass TO scheduler;
