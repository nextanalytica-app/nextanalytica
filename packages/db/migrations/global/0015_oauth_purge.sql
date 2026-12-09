-- The worker's daily purge of the OAuth server's leftovers (purge_oauth): anyone can start an authorization or register
-- a client without signing in, so expired requests and codes, and clients nobody has used for 30 days, are deleted
-- instead of kept forever. The scheduler reads only the columns the purge decides by.
GRANT SELECT (client_id, expires_at), DELETE ON oauth_request, oauth_code TO scheduler;
GRANT SELECT (client_id, kind, created_at, fetched_at), DELETE ON oauth_client TO scheduler;
GRANT SELECT (client_id) ON oauth_token TO scheduler;
