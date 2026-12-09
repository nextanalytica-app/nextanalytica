-- Source sign-ins (BACKLOG E8.1): each sign-in with a vendor in flight for ten minutes, found again by its state when
-- the vendor sends the person back to /api/sources/callback. The App API's only.
CREATE TABLE source_signin (
  state_hash  text PRIMARY KEY,
  project_id  uuid NOT NULL REFERENCES project_registry(project_id) ON DELETE CASCADE,
  kind        text NOT NULL,
  member_id   uuid NOT NULL REFERENCES member(id),
  verifier    text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, DELETE ON source_signin TO app_api;
