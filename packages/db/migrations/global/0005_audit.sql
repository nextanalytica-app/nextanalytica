-- Who changed what (BACKLOG E13.5, §12 Audit): settings, domains, keys, roles, invites, ownership and deletion from the
-- App API, and every writing call of an agent. Append-only for every role: a row can't be changed, and can be deleted
-- only after its 12 months. No values a person typed (an invitee's address, a note's text), only what changed.
CREATE TABLE audit_log (
  id          uuid PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  actor_id    uuid,                                   -- the member; NULL for the system (a job, the edge)
  via         text NOT NULL CHECK (via IN ('web', 'agent', 'system')),
  project_id  uuid,
  action      text NOT NULL CHECK (action ~ '^[a-z_.]{1,60}$'),
  target      text CHECK (target IS NULL OR length(target) <= 200),
  detail      jsonb NOT NULL DEFAULT '{}' CHECK (length(detail::text) <= 2000)
);
CREATE INDEX audit_log_project ON audit_log (project_id, at DESC);
CREATE INDEX audit_log_actor ON audit_log (actor_id, at DESC);

CREATE FUNCTION audit_log_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'audit_log is append-only'; END IF;
  IF OLD.at > now() - interval '12 months' THEN RAISE EXCEPTION 'audit_log rows are kept 12 months'; END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();
