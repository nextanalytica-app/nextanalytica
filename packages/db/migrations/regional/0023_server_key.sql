-- Server events (BACKLOG E4.1): a project's secret key for its own servers, kept as its SHA-256 only. The edge finds
-- the project by the hash (its key list), so the key itself is shown once, when it's made.
ALTER TABLE project ADD COLUMN server_key_hash text, ADD COLUMN server_key_at timestamptz;
