-- Where a project's data starts, once it moved to a longer history: the first day it still kept then (the move sets it,
-- Projects.setRetention). NULL for a project that never moved: its data starts 30 days before its creation day.
ALTER TABLE project ADD COLUMN data_from date;
