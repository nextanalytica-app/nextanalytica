-- History import (GA4 and Search Console): where a source's backfill stands. `history_target` is the oldest day we
-- ask for, `history_reached` the oldest day we have; the worker walks from one toward the other, backing off after
-- an error (`history_next_at`). `history_choice` is the property the history was read from, so a changed choice
-- starts over instead of mixing two properties.
ALTER TABLE source
  ADD COLUMN history_target date,
  ADD COLUMN history_reached date,
  ADD COLUMN history_status text CHECK (history_status IN ('pending','running','done','failed')),
  ADD COLUMN history_error text,
  ADD COLUMN history_next_at timestamptz,
  ADD COLUMN history_choice text;
-- sources already connected get their history too
UPDATE source SET history_status = 'pending' WHERE kind IN ('ga4','gsc') AND status <> 'disconnected';
GRANT UPDATE (history_target, history_reached, history_status, history_error, history_next_at, history_choice) ON source TO sync;
-- the scheduler queues the backfill for sources that are pending and due
GRANT SELECT (history_status, history_next_at) ON source TO scheduler;
