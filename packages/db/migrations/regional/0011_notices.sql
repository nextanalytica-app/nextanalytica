-- The short emails (BACKLOG E10.6, §7.14, §8.2): who was told about which insight, so each person hears once.
CREATE TABLE insight_notice (
  insight_id uuid NOT NULL REFERENCES insight(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES project(id),
  member_id  uuid NOT NULL,
  sent_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (insight_id, member_id)
);
ALTER TABLE insight_notice ENABLE ROW LEVEL SECURITY;
CREATE POLICY in_scope ON insight_notice TO app_api, connector, sync USING (project_id = ANY (na_scope())) WITH CHECK (project_id = ANY (na_scope()));
CREATE POLICY every_project ON insight_notice TO scheduler, retention USING (true) WITH CHECK (true);
GRANT SELECT, INSERT ON insight_notice TO scheduler;
GRANT SELECT, DELETE ON insight_notice TO retention;
-- the scheduler reads who sees what: dismissed and seen insights
GRANT SELECT ON insight_state TO scheduler;
