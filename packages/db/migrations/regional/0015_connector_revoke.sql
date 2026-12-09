-- Disconnecting a connector (BACKLOG E11.2): the App API can't open a sealed sign-in (§12), so it queues the
-- worker, which takes the tokens back at the tool and deletes the sealed value.
GRANT DELETE ON secret TO scheduler;
GRANT INSERT ON job TO connector;
