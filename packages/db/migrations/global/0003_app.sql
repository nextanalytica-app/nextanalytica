-- The App API (BACKLOG E5.2, E5.3, E5.6): web sign-in, project ids people read out, invite links, one owner per project.

-- Where the web app goes after an email link signs someone in: a path on our own host, never a full URL.
ALTER TABLE signin_link ADD COLUMN next text CHECK (next IS NULL OR (next LIKE '/%' AND next NOT LIKE '//%'));
CREATE INDEX signin_link_email ON signin_link (email, expires_at);   -- the per-address limit on links

-- "Project ID" in the Tracking window: a short number people can read out; random, so it says nothing about our size.
ALTER TABLE project_registry ADD COLUMN num integer UNIQUE CHECK (num BETWEEN 100000 AND 9999999);

-- An invite link signs the invited address in and joins it in one step; only the link's SHA-256 is kept.
ALTER TABLE invite ADD COLUMN token_hash text UNIQUE;
CREATE UNIQUE INDEX invite_open ON invite (project_id, email) WHERE accepted_at IS NULL;

-- Exactly one owner per project (§12): a transfer demotes the old owner before it promotes the new one.
CREATE UNIQUE INDEX project_one_owner ON project_role (project_id) WHERE role = 'owner';
CREATE INDEX project_role_member ON project_role (member_id);
