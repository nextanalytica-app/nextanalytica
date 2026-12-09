-- An owner or admin can Refuse an agent's request for a yes (project windows, Access): the request ends, the agent is told
-- no at once and is not frozen. Unlike 'frozen', no incident opens.
ALTER TABLE steering_approval DROP CONSTRAINT steering_approval_outcome_check;
ALTER TABLE steering_approval ADD CONSTRAINT steering_approval_outcome_check CHECK (outcome IN ('allowed', 'frozen', 'refused'));
