-- The region's job queue and scheduler (BACKLOG E2.7, §4 Scheduler): jobs wait in Postgres, workers take them with
-- SKIP LOCKED, a failed job comes back later (backoff) and stops after its attempts (dead, kept for a look).
CREATE TABLE job (
  id            uuid PRIMARY KEY,
  kind          text NOT NULL CHECK (kind ~ '^[a-z_]{1,40}$'),
  payload       jsonb NOT NULL DEFAULT '{}',
  dedupe        text,                                       -- one open job per kind and key
  run_at        timestamptz NOT NULL DEFAULT now(),
  attempts      int NOT NULL DEFAULT 0,
  max_attempts  int NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 50),
  locked_by     text,
  locked_until  timestamptz,
  last_error    text CHECK (last_error IS NULL OR length(last_error) <= 2000),
  created_at    timestamptz NOT NULL DEFAULT now(),
  started_at    timestamptz,
  done_at       timestamptz,
  dead_at       timestamptz
);
CREATE INDEX job_due ON job (run_at) WHERE done_at IS NULL AND dead_at IS NULL;
CREATE UNIQUE INDEX job_one_open ON job (kind, dedupe) WHERE dedupe IS NOT NULL AND done_at IS NULL AND dead_at IS NULL;
CREATE INDEX job_finished ON job (coalesce(done_at, dead_at)) WHERE done_at IS NOT NULL OR dead_at IS NOT NULL;

-- One leader per region runs the schedule: whoever holds the lease until it runs out.
CREATE TABLE job_lease (name text PRIMARY KEY, holder text NOT NULL, until timestamptz NOT NULL);
-- When each scheduled job was last queued, so a new leader doesn't queue it twice.
CREATE TABLE job_schedule (name text PRIMARY KEY, last_at timestamptz NOT NULL);

-- A deleted project's data, store by store (E13.2): each step's row is the proof it was done.
ALTER TABLE project ADD COLUMN purged_at timestamptz;
CREATE TABLE deletion_ledger (
  project_id uuid NOT NULL,
  store      text NOT NULL,                                 -- clickhouse:<table>, postgres:<table>
  rows       bigint,
  done_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, store)
);
