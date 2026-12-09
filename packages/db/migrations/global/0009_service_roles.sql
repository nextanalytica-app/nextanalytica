-- The services' roles on the global layer too (BACKLOG E5.1, §12 Database roles): the App API as app_api, the MCP server
-- as connector, the worker as scheduler, each reaching only the tables it uses. The owner runs migrations and support's
-- commands; no service connects as it. Roles belong to the whole server; each environment gives them a login once.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['app_api', 'connector', 'scheduler'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('CREATE ROLE %I NOLOGIN', r); END IF;
  END LOOP;
END $$;

-- the App API: accounts, sessions, projects and who is on them, invites, sign-ins; tokens only to read and end them
GRANT SELECT, INSERT, UPDATE, DELETE ON member, member_login, auth_session, signin_link, project_registry, project_role,
  invite, member_client, mcp_client, connector_signin, waitlist TO app_api;
GRANT SELECT, DELETE ON oauth_token, oauth_code, oauth_request TO app_api;

-- the MCP server: the OAuth server for agents, its own sign-in, the skills plugin's links; projects and roles to read
GRANT SELECT, INSERT, UPDATE, DELETE ON member, member_login, auth_session, signin_link, member_client, mcp_client,
  oauth_client, oauth_code, oauth_request, oauth_token, skills_link, waitlist TO connector;
GRANT SELECT ON project_registry, project_role, invite TO connector;

-- the worker: who is on each project (runner order, emails), connectors' client registrations, old waitlist rows
GRANT SELECT ON member, project_registry, project_role TO scheduler;
GRANT SELECT, INSERT, UPDATE ON mcp_client TO scheduler;
GRANT SELECT, DELETE ON waitlist TO scheduler;

-- the audit log is written, never changed, by the services (its trigger keeps rows 12 months)
GRANT INSERT ON audit_log TO app_api, connector;

-- a statement can't run away on the global layer either
ALTER ROLE app_api SET statement_timeout = '15s';
ALTER ROLE connector SET statement_timeout = '10s';
