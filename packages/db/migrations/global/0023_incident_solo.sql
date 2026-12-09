-- Agentic steering, the review of #54: an incident remembers whether the agent's own person was alone when it opened,
-- with no other owner or admin on the projects where the agent was steered. They may release their own agent only if
-- they were alone then and are alone now, so demoting or removing a teammate after the freeze doesn't hand the release
-- back to them. Incidents from before this column count as not alone (the safe side): a teammate releases them.
ALTER TABLE incident ADD COLUMN solo boolean NOT NULL DEFAULT false;
