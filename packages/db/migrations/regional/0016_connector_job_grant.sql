-- 0015 let the MCP server queue jobs, which it never does: taken back (least privilege, §12).
REVOKE INSERT ON job FROM connector;
