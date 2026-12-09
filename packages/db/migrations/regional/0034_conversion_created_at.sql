-- When a conversion was set. It matters for click conversions only: one counts the tag's clicks from then on, after a
-- rebuild too (the tag sent nothing for it before), and set_conversions keeps it while a key stays a click conversion.
-- Every other conversion is dated anew on each save, and nothing reads its date.
ALTER TABLE conversion_def ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
