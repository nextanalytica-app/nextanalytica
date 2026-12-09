-- Row-level security for project_role and agentic steering's tables, step 1 of 2 (code audit 2026-11-30, M1; plan
-- docs/superpowers/specs/2026-11-30-global-rls-steering-design.md). Today a query that forgets `WHERE member_id = $1`
-- reads another member's rows; with these policies on, such a slip returns nothing instead.
--
-- This release writes the policies and the lookups below, and the code sets its scope (`asMember`, `asTeammate`,
-- `scoped` in packages/db) or calls a lookup on every path that touches these tables. Row-level security stays OFF:
-- a policy on a table without it holds nothing, so a path missed here harms nobody. The next release turns it on
-- (migrations/next/global/0030_global_rls_on.sql, which the integration suites already apply, so a missed path fails
-- there now). Rollback of that step: `ALTER TABLE … DISABLE ROW LEVEL SECURITY`, no data change.

-- The questions that read across members on purpose, one function each. Each runs as this migration's owner, who owns
-- the tables (row-level security doesn't hold a table's owner), with a fixed search_path (pg_temp last, so a temporary
-- table can't stand in for one of ours), and only the services that ask it may call it. Each answers its question only.

-- One member's role on one project, or null: an invite still good while its sender may invite (before the invitee is
-- on the project), a runner still on the project (the worker), a skills plugin's member still on its project.
CREATE FUNCTION na_role_of(project uuid, member uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT role FROM public.project_role WHERE project_id = $1 AND member_id = $2
$$;
REVOKE ALL ON FUNCTION na_role_of(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION na_role_of(uuid, uuid) TO app_api, connector, scheduler;

-- Whether an owner or admin other than this member is on any of these projects: the solo check when an agent is frozen,
-- and again when its own person would release it (Security). It must see a teammate the member can't see any more.
CREATE FUNCTION na_other_admin(projects uuid[], member uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.project_role WHERE project_id = ANY ($1) AND member_id <> $2 AND role IN ('owner', 'admin'))
$$;
REVOKE ALL ON FUNCTION na_other_admin(uuid[], uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION na_other_admin(uuid[], uuid) TO app_api, connector;

-- A project's owners and admins, by address: whom the worker emails about an agent's request for a yes.
CREATE FUNCTION na_project_admins(project uuid) RETURNS TABLE (email text, role text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT m.email, r.role FROM public.project_role r JOIN public.member m ON m.id = r.member_id
  WHERE r.project_id = $1 AND r.role IN ('owner', 'admin')
$$;
REVOKE ALL ON FUNCTION na_project_admins(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION na_project_admins(uuid) TO scheduler;

-- The incident chain's last hash, whoever's incident it is: one chain over every project's incidents, so a new one
-- links to it (read under the chain's lock, packages/db/src/steering.ts). The hash only, never the incident.
CREATE FUNCTION na_incident_head() RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT hash FROM public.incident ORDER BY seq DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION na_incident_head() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION na_incident_head() TO app_api, connector;

-- The worker's purge of steering's records past their retention (0020, 0021): calls after 30 days, steering answers
-- and requests after 90, a connection's clients once it made no call for 30. By age only; it reads nothing back.
CREATE FUNCTION na_purge_steering() RETURNS TABLE (calls int, events int, clients int, approvals int)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  DELETE FROM public.connection_call WHERE at < now() - interval '30 days';
  GET DIAGNOSTICS calls = ROW_COUNT;
  DELETE FROM public.steering_event WHERE at < now() - interval '90 days';
  GET DIAGNOSTICS events = ROW_COUNT;
  DELETE FROM public.connection_client c WHERE c.first_seen < now() - interval '30 days'
    AND NOT EXISTS (SELECT 1 FROM public.connection_call k WHERE k.connection_kind = c.connection_kind AND k.connection_id = c.connection_id);
  GET DIAGNOSTICS clients = ROW_COUNT;
  DELETE FROM public.steering_approval WHERE asked_at < now() - interval '90 days';
  GET DIAGNOSTICS approvals = ROW_COUNT;
  RETURN NEXT;
END
$$;
REVOKE ALL ON FUNCTION na_purge_steering() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION na_purge_steering() TO scheduler;

-- The policies (held until 0030 turns row-level security on). na_member() and na_scope() are 0027's.

-- Who may do what: a member's own roles, and everyone's on the projects in scope (a team, the Access window). A role
-- is written only for a project in scope: creating one, accepting an invite and changing a team scope to it first.
CREATE POLICY own_or_scope ON project_role TO app_api, connector, scheduler
  USING (member_id = na_member() OR project_id = ANY (na_scope())) WITH CHECK (project_id = ANY (na_scope()));

-- A connection's calls, steering answers, clients and freeze belong to its member: the MCP server always knows them.
-- The App API works on them as that member only when an owner or admin freezes the agent (Freeze this agent).
CREATE POLICY own ON connection_call TO connector, app_api USING (member_id = na_member()) WITH CHECK (member_id = na_member());
CREATE POLICY own ON steering_event TO connector, app_api USING (member_id = na_member()) WITH CHECK (member_id = na_member());
CREATE POLICY own ON connection_client TO connector, app_api USING (member_id = na_member()) WITH CHECK (member_id = na_member());
-- the Security screen names a teammate's agent on its request; the worker, in the email about one
CREATE POLICY team ON connection_client FOR SELECT TO app_api
  USING (member_id IN (SELECT member_id FROM project_role WHERE project_id = ANY (na_scope())));
CREATE POLICY asked ON connection_client FOR SELECT TO scheduler
  USING (EXISTS (SELECT 1 FROM steering_approval a WHERE a.connection_kind = connection_client.connection_kind AND a.connection_id = connection_client.connection_id));

-- An incident: its member's, and the Security screen's of every project it touched (its owners and admins release or
-- revoke; the App API checks the role). The chain's last hash comes from na_incident_head().
CREATE POLICY own ON incident TO connector, app_api USING (member_id = na_member()) WITH CHECK (member_id = na_member());
CREATE POLICY in_scope ON incident FOR SELECT TO app_api USING (projects && na_scope());
CREATE POLICY close_in_scope ON incident FOR UPDATE TO app_api USING (projects && na_scope()) WITH CHECK (projects && na_scope());
-- a freeze goes with its incident
CREATE POLICY own ON connection_freeze TO connector, app_api USING (member_id = na_member()) WITH CHECK (member_id = na_member());
CREATE POLICY by_incident ON connection_freeze FOR SELECT TO app_api
  USING (EXISTS (SELECT 1 FROM incident i WHERE i.id = connection_freeze.incident_id));
CREATE POLICY release_by_incident ON connection_freeze FOR UPDATE TO app_api
  USING (EXISTS (SELECT 1 FROM incident i WHERE i.id = connection_freeze.incident_id))
  WITH CHECK (EXISTS (SELECT 1 FROM incident i WHERE i.id = connection_freeze.incident_id));

-- An agent's request for a yes: the MCP server's as its member; the Security screen's on its projects (answered only
-- on a project in scope); the worker's, every one, to email the owners and admins and to purge.
CREATE POLICY own ON steering_approval TO connector USING (member_id = na_member()) WITH CHECK (member_id = na_member());
CREATE POLICY own_or_scope ON steering_approval TO app_api
  USING (member_id = na_member() OR project_id = ANY (na_scope())) WITH CHECK (project_id = ANY (na_scope()));
CREATE POLICY every_request ON steering_approval TO scheduler USING (true) WITH CHECK (true);

-- A project's rule switches: read by the MCP server and switched by the App API for the project in scope.
CREATE POLICY in_scope ON steering_rule_state TO app_api, connector
  USING (project_id = ANY (na_scope())) WITH CHECK (project_id = ANY (na_scope()));
