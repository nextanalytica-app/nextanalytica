-- A run ticket is a bearer secret (§10.2): only its SHA-256 is kept, like every other token (§12). The routine
-- brings the ticket; the lookup hashes it here. A pulled run gets a new ticket when it's taken (pull mode).
UPDATE run SET ticket = encode(sha256(convert_to(ticket, 'UTF8')), 'hex') WHERE ticket LIKE 'rt\_%';
COMMENT ON COLUMN run.ticket IS 'SHA-256 (hex) of the single-use run ticket; the ticket itself is never stored';

CREATE OR REPLACE FUNCTION run_by_ticket(t text) RETURNS TABLE (id uuid, project_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT id, project_id FROM run WHERE ticket = encode(sha256(convert_to(t, 'UTF8')), 'hex')
$$;
