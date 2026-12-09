-- Row-level security on the global layer (security review 2026-11-30), where a per-request scope fits. The global
-- layer is who people are and what they may do: most of its reads find a row by a secret's hash before anyone is known
-- (a session, a token, an invite), or read across members and projects on purpose (a team, the steering chain), so a
-- scope set per request can't guard them; grants do. packages/db/test/global-rls.int.test.ts names each such table
-- and why, and fails for a new table that neither has policies nor is named there.
--
-- Where a scope fits, the regional pattern (regional 0006) holds: each transaction says whose rows it works on, and an
-- unscoped service sees nothing. The owner (migrations, support's commands) is not held by any of it.

-- The member this transaction works for (`asMember` in packages/db); none when nothing was set.
CREATE FUNCTION na_member() RETURNS uuid LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT nullif(current_setting('na.member', true), '')::uuid
$$;
-- The projects this transaction is scoped to (`scoped`), as in each region; none when nothing was set.
CREATE FUNCTION na_scope() RETURNS uuid[] LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT coalesce(nullif(current_setting('na.projects', true), ''), '{}')::uuid[]
$$;

-- A sign-in to a connector or a source under way: its member's own. Another member's browser can neither finish nor
-- spend it. Anyone's purge may delete one more than ten minutes old, which nobody can finish anymore.
ALTER TABLE connector_signin ENABLE ROW LEVEL SECURITY;
CREATE POLICY own ON connector_signin TO app_api
  USING (member_id = na_member() OR created_at < now() - interval '10 minutes') WITH CHECK (member_id = na_member());
ALTER TABLE source_signin ENABLE ROW LEVEL SECURITY;
CREATE POLICY own ON source_signin TO app_api
  USING (member_id = na_member() OR created_at < now() - interval '10 minutes') WITH CHECK (member_id = na_member());

-- An erasure is recorded for the project the service is scoped to (forget_person, support's erase).
ALTER TABLE erasure ENABLE ROW LEVEL SECURITY;
CREATE POLICY in_scope ON erasure TO app_api, connector
  USING (project_id = ANY (na_scope())) WITH CHECK (project_id = ANY (na_scope()));

-- Nothing changes a session or a login in place: they are made and deleted (0009 granted more).
REVOKE UPDATE ON auth_session, member_login FROM app_api, connector;
REVOKE UPDATE ON connector_signin FROM app_api;
