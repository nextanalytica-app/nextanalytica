-- Sources (BACKLOG E8.1): the `sync` role opens a source's sign-in for one sync, and only a source's (§12, as the
-- connector role only reaches connector tokens). It records each sync's outcome and an error status on the source.
CREATE POLICY source_tokens_only ON secret AS RESTRICTIVE FOR ALL TO sync USING (kind = 'source_token') WITH CHECK (kind = 'source_token');
GRANT SELECT ON secret, project_key TO sync;
-- a source's account name and currency come with the first sync
GRANT UPDATE (account_name, currency, tz) ON source TO sync;
