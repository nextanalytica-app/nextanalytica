-- A day's rollups are rebuilt when its event count moves (apps/worker/src/rollups.ts): the count the last build read,
-- and when. A late event for yesterday, or an erasure, moves it; a quiet day is left as it is.
ALTER TABLE rollup_day ADD COLUMN built_events bigint, ADD COLUMN built_at timestamptz;
