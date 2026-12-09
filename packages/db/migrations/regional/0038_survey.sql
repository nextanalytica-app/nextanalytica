-- The post-conversion survey (spec 2026-11-30-conversion-survey): "How did you hear about us?", asked by the tag right
-- after a conversion the project counts. When it was switched on; NULL is off (the default). Owners and admins switch
-- it (the API's setSurvey, set_survey over MCP); the edge entry then carries its triggers as the tracker config's `sv`.
ALTER TABLE project ADD COLUMN survey_at timestamptz;
