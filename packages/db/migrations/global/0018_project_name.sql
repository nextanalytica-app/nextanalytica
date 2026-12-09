-- A project may exist before it has a domain (spec 2026-11-18): the registry keeps its name, and whether it is live
-- (regional project.live_at: a verified domain, main or extra, or go_live), so dash's list shows it tracking. Only
-- that, no analytics. The regional API writes it; the migrate script copies it once from each region.
ALTER TABLE project_registry ADD COLUMN name text, ADD COLUMN live_at timestamptz;
UPDATE project_registry SET name = domain, live_at = verified_at;
ALTER TABLE project_registry ALTER COLUMN name SET NOT NULL, ALTER COLUMN domain DROP NOT NULL;
-- until every writer sends a name, an insert without one is named by its domain
CREATE FUNCTION project_registry_default_name() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.name := COALESCE(NEW.name, NEW.domain); RETURN NEW; END $$;
CREATE TRIGGER project_registry_default_name BEFORE INSERT ON project_registry FOR EACH ROW EXECUTE FUNCTION project_registry_default_name();
