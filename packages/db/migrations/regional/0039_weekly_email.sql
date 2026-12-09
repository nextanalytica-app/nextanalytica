-- The weekly email (owner decision 2026-11-30): each Monday at 08:00 in the project's time zone, last week's numbers to
-- the project's members who get it. Private to the team: no public link (BACKLOG, public dashboards: owner said no).
-- 0039, not 0038: feat/conversion-survey's 0038_survey.sql is open at the same time.

-- A member's own choice for one project. No row is the default by their role: on for an owner or admin, off for a
-- member. `lang` is the email's language, en or uk; null takes the project's.
CREATE TABLE weekly_email_choice (
  project_id uuid NOT NULL REFERENCES project(id),
  member_id  uuid NOT NULL,
  subscribed boolean NOT NULL,
  lang       text CHECK (lang IN ('en', 'uk')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, member_id)
);

-- Each week's email to each member, claimed before it is sent: a worker that restarts never sends a week twice.
-- `week` is the Monday the reported week starts on, in the project's time zone; `sent_at` stays null while sending.
CREATE TABLE weekly_email_sent (
  project_id uuid NOT NULL REFERENCES project(id),
  member_id  uuid NOT NULL,
  week       date NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz,
  PRIMARY KEY (project_id, member_id, week)
);

ALTER TABLE weekly_email_choice ENABLE ROW LEVEL SECURITY;
CREATE POLICY in_scope ON weekly_email_choice TO app_api, connector, sync USING (project_id = ANY (na_scope())) WITH CHECK (project_id = ANY (na_scope()));
CREATE POLICY every_project ON weekly_email_choice TO scheduler, retention USING (true) WITH CHECK (true);
ALTER TABLE weekly_email_sent ENABLE ROW LEVEL SECURITY;
CREATE POLICY in_scope ON weekly_email_sent TO app_api, connector, sync USING (project_id = ANY (na_scope())) WITH CHECK (project_id = ANY (na_scope()));
CREATE POLICY every_project ON weekly_email_sent TO scheduler, retention USING (true) WITH CHECK (true);

-- app_api: the member's switch in the Agent window, and the email's unsubscribe link
GRANT SELECT, INSERT, UPDATE, DELETE ON weekly_email_choice TO app_api;
-- scheduler: who gets it, and the claim; a failed send gives its claim back. It reads link_campaign's links too, so
-- ROAS by campaign in the email is the number `query` gives.
GRANT SELECT ON weekly_email_choice TO scheduler;
GRANT SELECT, INSERT, UPDATE, DELETE ON weekly_email_sent TO scheduler;
GRANT SELECT ON campaign_link TO scheduler;
-- retention: a deleted project's rows, and sent weeks past 13 months
GRANT SELECT, DELETE ON weekly_email_choice, weekly_email_sent TO retention;
