-- Agentic steering, before its first deploy (the review of phase 2): the MCP server asks for a person's yes but must
-- never write one. 0021 let its role insert any column of steering_approval, an outcome and a grant included; it may now
-- insert only a request's own columns. Answering stays the App API's (its UPDATE of the answer columns, 0021).
REVOKE INSERT ON steering_approval FROM connector;
GRANT INSERT (id, connection_kind, connection_id, member_id, project_id, violation, tool, args_hash, people, asked_at,
  expires_at, connector_id, connector_name, action) ON steering_approval TO connector;
