-- The beta's waitlist (BACKLOG E14.6, §16.3). With SIGNUP=waitlist, a new address that wasn't invited and wasn't let in
-- is put here instead of getting a sign-in link; support lets people in (`pnpm --filter @nextanalytica/api beta`).
-- An address only: deleted once it becomes a member, or after 12 months.
CREATE TABLE waitlist (
  email      text PRIMARY KEY,
  asked_at   timestamptz NOT NULL DEFAULT now(),
  let_in_at  timestamptz
);
CREATE INDEX waitlist_waiting ON waitlist (asked_at) WHERE let_in_at IS NULL;
