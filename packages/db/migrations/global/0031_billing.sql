-- Billing (docs/superpowers/specs/2026-11-30-billing-design.md): Free, Business per project, Studio per account. The
-- payment provider (Stripe today, behind apps/api/src/billing-provider.ts; which one is the owner's decision) is the
-- truth about a subscription; these rows are its copy, written by the App API's webhook and read by every service
-- through na_plans() below. Nothing here names a provider's fields. An account is a member (§7.12): no organization.

-- A member's customer at the payment provider, and their Studio subscription (up to 10 projects they own).
CREATE TABLE billing_account (
  member_id                uuid PRIMARY KEY REFERENCES member(id) ON DELETE CASCADE,
  provider                 text NOT NULL DEFAULT 'stripe',
  customer_id              text UNIQUE,           -- the provider's customer
  studio_subscription_id   text UNIQUE,
  studio_status            text,                  -- active, trialing, past_due, canceled, unpaid, incomplete, paused
  studio_period_end        timestamptz,
  studio_cancel_at_end     boolean NOT NULL DEFAULT false,
  studio_payment_failed_at timestamptz,           -- the last invoice.payment_failed; cleared when it is paid again
  event_at                 timestamptz,           -- the newest provider event applied: an older one, out of order, is ignored
  updated_at               timestamptz NOT NULL DEFAULT now()
);

-- A project's plan: comped, its trial, its own Business subscription, or a seat in its owner's Studio. No row is Free
-- with no trial used.
CREATE TABLE project_plan (
  project_id        uuid PRIMARY KEY REFERENCES project_registry(project_id) ON DELETE CASCADE,
  comped            boolean NOT NULL DEFAULT false, -- grandfathered or given by the owner: every feature, no bill
  comped_note       text,
  trial_ends_at     timestamptz,                    -- set once, the first time someone tries a money feature
  provider          text,
  paid_by           uuid REFERENCES member(id) ON DELETE SET NULL,  -- whose customer pays its Business
  subscription_id   text UNIQUE,                    -- its Business subscription
  status            text,
  period_end        timestamptz,
  cancel_at_end     boolean NOT NULL DEFAULT false,
  payment_failed_at timestamptz,
  studio_member_id  uuid REFERENCES member(id) ON DELETE SET NULL,  -- the Studio it has a seat in; counts while that member owns it
  event_at          timestamptz,
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX project_plan_studio ON project_plan (studio_member_id) WHERE studio_member_id IS NOT NULL;

-- The provider's webhook events already applied, by id: a repeat is acknowledged and changes nothing.
CREATE TABLE billing_event (
  provider    text NOT NULL,
  id          text NOT NULL,
  type        text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, id)
);

-- Grandfathered: every project that exists when billing ships keeps every feature (the owner's own projects too).
INSERT INTO project_plan (project_id, comped, comped_note) SELECT project_id, true, 'launch' FROM project_registry;

-- Row-level security, as 0027 and 0029: a project's plan for the projects in scope, a member's account for that member.
ALTER TABLE project_plan ENABLE ROW LEVEL SECURITY;
CREATE POLICY in_scope ON project_plan TO app_api USING (project_id = ANY (na_scope())) WITH CHECK (project_id = ANY (na_scope()));
ALTER TABLE billing_account ENABLE ROW LEVEL SECURITY;
CREATE POLICY own ON billing_account TO app_api USING (member_id = na_member()) WITH CHECK (member_id = na_member());

GRANT SELECT, INSERT, UPDATE ON project_plan, billing_account TO app_api;
GRANT SELECT, INSERT ON billing_event TO app_api;

-- The plan of each project, for every service's check (packages/db/src/billing.ts): the project's own row, and its
-- Studio's subscription while the Studio's member still owns the project. A teammate's agent needs the owner's Studio,
-- which row-level security keeps from them, so this answers the plan only, never the account.
CREATE FUNCTION na_plans(projects uuid[]) RETURNS TABLE (
  project_id uuid, comped boolean, trial_ends_at timestamptz, status text, period_end timestamptz, cancel_at_end boolean, payment_failed_at timestamptz,
  paid_by uuid, studio_member_id uuid, studio_status text, studio_period_end timestamptz, studio_cancel_at_end boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT x.id, coalesce(p.comped, false), p.trial_ends_at, p.status, p.period_end, coalesce(p.cancel_at_end, false), p.payment_failed_at,
         p.paid_by, s.member_id, s.studio_status, s.studio_period_end, coalesce(s.studio_cancel_at_end, false)
  FROM unnest($1) AS x(id)
  LEFT JOIN public.project_plan p ON p.project_id = x.id
  LEFT JOIN public.billing_account s ON s.member_id = p.studio_member_id
    AND EXISTS (SELECT 1 FROM public.project_role r WHERE r.project_id = x.id AND r.member_id = p.studio_member_id AND r.role = 'owner')
$$;
REVOKE ALL ON FUNCTION na_plans(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION na_plans(uuid[]) TO app_api, connector, scheduler;

-- The Business trial, once per project: set when it was never set and the project isn't comped. Answers its end, the
-- new one or the one already there. The App API and the MCP server check the person's role on the project first; the
-- worker starts one only for a feature already in use (a source or a schedule set while billing wasn't enforced).
CREATE FUNCTION na_start_trial(project uuid, days int) RETURNS timestamptz
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE ends timestamptz;
BEGIN
  IF days NOT BETWEEN 1 AND 31 THEN RAISE EXCEPTION 'a trial is 1 to 31 days'; END IF;
  INSERT INTO public.project_plan (project_id, trial_ends_at) VALUES (project, now() + make_interval(days => days))
  ON CONFLICT (project_id) DO UPDATE SET trial_ends_at = EXCLUDED.trial_ends_at, updated_at = now()
    WHERE project_plan.trial_ends_at IS NULL AND NOT project_plan.comped;
  SELECT trial_ends_at INTO ends FROM public.project_plan WHERE project_id = project;
  RETURN ends;
END
$$;
REVOKE ALL ON FUNCTION na_start_trial(uuid, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION na_start_trial(uuid, int) TO app_api, connector, scheduler;
