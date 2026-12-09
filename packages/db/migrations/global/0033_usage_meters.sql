-- Usage pricing (docs/superpowers/specs/2026-12-05-usage-pricing-design.md): each project's usage of the four meters
-- this month, counted hourly by the worker's `usage` job, and the spending limits its owner sets. Both are read by every
-- service's check (packages/db/src/billing.ts) through na_usage() below, next to na_plans (0031). A project with no row
-- for a meter has used none of it. Months are UTC.

CREATE TABLE project_meter (
  project_id uuid NOT NULL REFERENCES project_registry(project_id) ON DELETE CASCADE,
  month      date NOT NULL,                     -- the first day of the UTC month
  meter      text NOT NULL CHECK (meter IN ('events', 'orders', 'ad_accounts', 'runs')),
  units      bigint NOT NULL,
  notified   smallint NOT NULL DEFAULT 0,       -- the highest threshold already emailed this month (80, 100)
  counted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, month, meter)
);

-- Row-level security, as 0029 and 0031: the App API reads the projects in scope; the worker counts every project.
ALTER TABLE project_meter ENABLE ROW LEVEL SECURITY;
CREATE POLICY in_scope ON project_meter FOR SELECT TO app_api USING (project_id = ANY (na_scope()));
CREATE POLICY every_project ON project_meter TO scheduler USING (true) WITH CHECK (true);
GRANT SELECT ON project_meter TO app_api;
GRANT SELECT, INSERT, UPDATE ON project_meter TO scheduler;

-- The owner's spending limit per meter, in whole dollars a month ({"orders": 50}); none set is no limit. The App API
-- already may update project_plan in scope; every reader cleans it (cleanLimits in @nextanalytica/core/plans).
ALTER TABLE project_plan ADD COLUMN limits jsonb NOT NULL DEFAULT '{}';

-- This month's usage and the limits of each project, for every service's check. The MCP server's role reads neither
-- table: this answers the counts and the limits only.
CREATE FUNCTION na_usage(projects uuid[]) RETURNS TABLE (project_id uuid, limits jsonb, usage jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT x.id, coalesce(p.limits, '{}'::jsonb),
         coalesce((SELECT jsonb_object_agg(m.meter, m.units) FROM public.project_meter m
                   WHERE m.project_id = x.id AND m.month = date_trunc('month', now() AT TIME ZONE 'UTC')::date), '{}'::jsonb)
  FROM unnest($1) AS x(id)
  LEFT JOIN public.project_plan p ON p.project_id = x.id
$$;
REVOKE ALL ON FUNCTION na_usage(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION na_usage(uuid[]) TO app_api, connector, scheduler;
