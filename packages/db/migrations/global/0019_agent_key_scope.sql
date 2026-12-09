-- An agent key is read only or read and set up (access design 2026-11-19). Keys made before stay read and set up.
ALTER TABLE agent_key ADD COLUMN scope text NOT NULL DEFAULT 'write' CHECK (scope IN ('read', 'write'));
