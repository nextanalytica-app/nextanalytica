-- Row-level security for project_role and agentic steering's tables, step 2 of 2: on. Held for the release after
-- 0029's (packages/db migrationFiles `next`): that release moves every query onto its scope or a lookup first, so the
-- code running when this applies is ready for it. The integration suites apply it already. To ship it, move this file
-- unchanged into migrations/global/. Rollback: `ALTER TABLE … DISABLE ROW LEVEL SECURITY` for each, no data change.
ALTER TABLE project_role ENABLE ROW LEVEL SECURITY;
ALTER TABLE connection_call ENABLE ROW LEVEL SECURITY;
ALTER TABLE steering_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE connection_client ENABLE ROW LEVEL SECURITY;
ALTER TABLE incident ENABLE ROW LEVEL SECURITY;
ALTER TABLE connection_freeze ENABLE ROW LEVEL SECURITY;
ALTER TABLE steering_approval ENABLE ROW LEVEL SECURITY;
ALTER TABLE steering_rule_state ENABLE ROW LEVEL SECURITY;

-- the worker purges through na_purge_steering() (0029): it reads or deletes no call or event itself any more
REVOKE SELECT, DELETE ON connection_call, steering_event FROM scheduler;
REVOKE DELETE ON connection_client, steering_approval FROM scheduler;
