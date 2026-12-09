-- A notice's rows are claimed before its email goes (apps/worker/src/notices.ts); when the send fails the worker gives them back.
GRANT DELETE ON insight_notice TO scheduler;
