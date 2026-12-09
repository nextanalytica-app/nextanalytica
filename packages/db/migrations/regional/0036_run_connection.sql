-- The connection a scheduled run was started on (security review 2026-11-29): an agent key's or an OAuth family's
-- "kind:id", set by start_run. While the run is open, that connection may call only the run's tools (RUN_TOOLS), so
-- text in the data can't turn an unwatched run into a write on any of the member's projects.
ALTER TABLE run ADD COLUMN runner_connection text;
