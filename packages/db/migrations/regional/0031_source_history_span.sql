-- History import, after review: a second GA4 or Search Console connection in a project doesn't import its own history
-- (`skipped`: the first one's would be purged by its choices), and a chunk too big for one step is read again smaller
-- (`history_span`: `week` or `day` until the month is in; NULL is the kind's own chunk, a month or 7 days).
ALTER TABLE source DROP CONSTRAINT IF EXISTS source_history_status_check;
ALTER TABLE source ADD CONSTRAINT source_history_status_check CHECK (history_status IN ('pending','running','done','failed','skipped'));
ALTER TABLE source ADD COLUMN IF NOT EXISTS history_span text CHECK (history_span IN ('week','day'));
GRANT UPDATE (history_span) ON source TO sync;
