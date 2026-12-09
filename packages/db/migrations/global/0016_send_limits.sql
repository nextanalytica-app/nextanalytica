-- Limits on the email the product sends for anyone who asks (security audit 2026-11-18).
-- A sign-in link is counted per mailbox, per requester and in all, so the requester is kept with each link: the SHA-256
-- of the address the request came from, never the address itself. The recent links are found by their expiry.
ALTER TABLE signin_link ADD COLUMN requester text;
CREATE INDEX signin_link_recent ON signin_link (expires_at);
CREATE INDEX signin_link_requester ON signin_link (requester, expires_at) WHERE requester IS NOT NULL;

-- Each invite email sent, kept an hour: at most so many an hour from one member and to one mailbox (its SHA-256).
CREATE TABLE invite_sent (
  sent_at       timestamptz NOT NULL DEFAULT now(),
  sender_id     uuid NOT NULL REFERENCES member(id) ON DELETE CASCADE,
  mailbox_hash  text NOT NULL
);
CREATE INDEX invite_sent_sender ON invite_sent (sender_id, sent_at);
CREATE INDEX invite_sent_mailbox ON invite_sent (mailbox_hash, sent_at);
GRANT SELECT, INSERT, DELETE ON invite_sent TO app_api;
