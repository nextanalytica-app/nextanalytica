-- Which of a vendor account's properties a source reads (BACKLOG E8.1): the Search Console site, the GA4 property, the
-- ads account. Picked by itself only when exactly one matches the project's domains; otherwise the person chooses in
-- Sources (`status = 'choose'`), from the candidates the last sync found, and can change it later.
ALTER TABLE source ADD COLUMN choice text, ADD COLUMN candidates jsonb;
ALTER TABLE source DROP CONSTRAINT source_status_check;
ALTER TABLE source ADD CONSTRAINT source_status_check CHECK (status IN ('connected','choose','error','disconnected'));
-- the sync finds the candidates, keeps them, and records the one it picked; it matches every domain of the project
GRANT UPDATE (choice, candidates) ON source TO sync;
GRANT SELECT ON project_domain TO sync;
