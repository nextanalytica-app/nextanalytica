-- Connectors (BACKLOG E11, A34): a tool's MCP server connected once for the project, by its address and how it signs
-- in; its tool list cached; its sign-in sealed in the secrets store, referenced by `connector_credential`.
ALTER TABLE connector ADD COLUMN name text;
ALTER TABLE connector ADD COLUMN url text;
ALTER TABLE connector ADD COLUMN auth text CHECK (auth IN ('oauth', 'api_key', 'none'));
ALTER TABLE connector ADD COLUMN tools jsonb;                 -- tools/list, cached: name, description, input schema, hints
ALTER TABLE connector ADD COLUMN tools_at timestamptz;
ALTER TABLE connector ADD COLUMN error text CHECK (error IS NULL OR length(error) <= 300);
ALTER TABLE connector ADD COLUMN blocked_by uuid;

-- The App API connects, reconnects and disconnects (owners and admins); it writes the credential's reference.
GRANT SELECT, INSERT, UPDATE, DELETE ON connector_credential TO app_api;
-- The MCP server opens one connector credential for one call (§12), refreshes it when it runs out, and marks the
-- connector's state; it can never see another kind of secret, such as a routine's token.
CREATE POLICY connector_tokens_only ON secret AS RESTRICTIVE FOR ALL TO connector USING (kind = 'connector_token') WITH CHECK (kind = 'connector_token');
GRANT SELECT, INSERT, DELETE ON secret TO connector;
GRANT SELECT, INSERT ON project_key TO connector;
GRANT SELECT ON connector_credential TO connector;
GRANT UPDATE (secret_ref, rotated_at) ON connector_credential TO connector;
GRANT UPDATE (status, error, tools, tools_at) ON connector TO connector;
