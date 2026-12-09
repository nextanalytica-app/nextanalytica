-- Agentic steering, TAINTED_WRITE (spec 2026-11-20 agentic-steering §2, decided 2026-11-28): after a connection read
-- outside text in the last 30 minutes, one of our own tools that changes something waits for an owner's or admin's
-- yes, as a connector write does under TAINTED_EGRESS. It uses TAINTED_EGRESS's tables as they are; only its shadow
-- week is new, and it counts from this deploy.
INSERT INTO steering_rule_since (rule) VALUES ('TAINTED_WRITE');
