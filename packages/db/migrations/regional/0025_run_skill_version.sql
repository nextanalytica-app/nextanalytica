-- A scheduled run is pinned to the skill's version when it fires: an edit after that never reaches the run, which
-- stops instead (security audit 2026-11-18). NULL for the setup's test run and for runs made before this.
ALTER TABLE run ADD COLUMN skill_version int;

-- set_conversions counts the kept days again through the worker, one job per project at a time, as a time zone
-- change does. The MCP server has no INSERT on job (0016): it may queue this one job, for a project in its scope.
CREATE FUNCTION queue_rebuild(p uuid) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO job (id, kind, payload, dedupe)
  SELECT gen_random_uuid(), 'rebuild_project', jsonb_build_object('projectId', p), 'rebuild:' || p
  WHERE p = ANY (na_scope())
  ON CONFLICT DO NOTHING
$$;
REVOKE ALL ON FUNCTION queue_rebuild(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION queue_rebuild(uuid) TO connector;
