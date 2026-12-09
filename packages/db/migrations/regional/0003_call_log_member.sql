-- The project page's setup checklist asks whether this member's agent has read this project yet (E7.8).
CREATE INDEX mcp_call_log_member ON mcp_call_log (project_id, member_id, at);
