-- Regional app servers (docs/superpowers/specs/2026-11-18-regional-hosts-design.md): dash lists projects of every
-- region from the global layer alone, so whether a project's tag was found is kept here too. Only that it was found,
-- no analytics. The regional API writes it when the edge reports the tag; the migrate script backfills it once.
ALTER TABLE project_registry ADD COLUMN verified_at timestamptz;
