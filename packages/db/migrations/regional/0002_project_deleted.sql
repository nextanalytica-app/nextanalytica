-- Deleting a project (BACKLOG E5.7, §18): the registry row goes at once in the global layer; here the project is marked,
-- its tag key is replaced so the old one matches nothing, and the retention job deletes its data in every store within
-- 30 days, finding its work by `deleted_at`.
ALTER TABLE project ADD COLUMN deleted_at timestamptz;
CREATE INDEX project_deleted ON project (deleted_at) WHERE deleted_at IS NOT NULL;
