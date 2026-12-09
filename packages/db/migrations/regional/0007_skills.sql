-- Skills (BACKLOG E9.3): the worker keeps every project's built-in skills in step with our code (a new skill, a newer
-- text), so the scheduler may add and update `skill` rows. Members' own skills are written by the App API only.
GRANT INSERT, UPDATE ON skill TO scheduler;
