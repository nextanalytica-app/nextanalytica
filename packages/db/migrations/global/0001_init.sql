-- Generated from DATA-ARCHITECTURE-nextanalytica.app.md §7 on 2026-11-16, then kept by hand. The doc and this file must agree.
-- The global layer (EU): accounts, sign-in, memberships, the project registry (A35).

-- Global layer, EU only
CREATE TABLE member           (id uuid PRIMARY KEY, email text UNIQUE NOT NULL, name text, created_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE member_login     (member_id uuid REFERENCES member(id), provider text CHECK (provider IN ('email','google','github','microsoft')), subject text, PRIMARY KEY (provider, subject));

CREATE TABLE auth_session     (id uuid PRIMARY KEY, member_id uuid NOT NULL REFERENCES member(id), expires_at timestamptz NOT NULL);

CREATE TABLE project_registry (project_id uuid PRIMARY KEY, region text NOT NULL CHECK (region IN ('eu','us')), domain text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE project_role     (project_id uuid REFERENCES project_registry(project_id), member_id uuid REFERENCES member(id), role text NOT NULL CHECK (role IN ('owner','admin','member')), since timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (project_id, member_id));

CREATE TABLE invite           (id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES project_registry(project_id), email text NOT NULL, role text NOT NULL CHECK (role IN ('admin','member')), invited_by uuid NOT NULL REFERENCES member(id), expires_at timestamptz NOT NULL, accepted_at timestamptz);
