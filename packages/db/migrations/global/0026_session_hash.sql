-- A browser session is kept as the SHA-256 of its id, as sign-in links, codes and tokens are (security review
-- 2026-11-30): the id is the `na_session` cookie, so a copy of this table (a backup, a replica) must sign no one in.
-- Live sessions are converted in place, so nobody is signed out; the column's new name makes code that still writes
-- an id in clear fail instead of storing it, and the check refuses anything but a hash.
ALTER TABLE auth_session ALTER COLUMN id TYPE text USING encode(sha256(convert_to(id::text, 'UTF8')), 'hex');
ALTER TABLE auth_session RENAME COLUMN id TO id_hash;
ALTER TABLE auth_session ADD CONSTRAINT auth_session_id_hash_check CHECK (id_hash ~ '^[0-9a-f]{64}$');
ALTER INDEX auth_session_pkey RENAME TO auth_session_id_hash_pkey;
