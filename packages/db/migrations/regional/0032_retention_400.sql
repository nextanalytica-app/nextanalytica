-- New projects keep 400 days of history (13 months with a margin). Projects that exist keep their value until the
-- retention move changes it; this only changes the default for a project row made from now on.
ALTER TABLE project ALTER COLUMN retention_days SET DEFAULT 400;
