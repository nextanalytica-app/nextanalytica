-- The worker's metrics (BACKLOG E14.1): how sources sync and how connectors fare, as counts, never a token or an error
-- text. The scheduler reads only the columns it counts.
GRANT SELECT (source_id, project_id, last_success_at, last_error_at) ON source_sync TO scheduler;
GRANT SELECT (id, project_id, status, blocked) ON connector TO scheduler;
-- the hourly source sync lists what to sync across projects (never a sign-in)
GRANT SELECT (id, project_id, kind, status, connected_at) ON source TO scheduler;
