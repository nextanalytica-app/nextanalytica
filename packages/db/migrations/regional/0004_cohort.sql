-- Cohorts (DATA-ARCHITECTURE §7.18): membership lives in ClickHouse `cohort_people` under one `computed_at`, kept here
-- with the size, so a read never mixes two computations. The definition is find_people's rule (did, did_not, property,
-- min_times, period).
ALTER TABLE cohort ADD COLUMN computed_at text, ADD COLUMN size integer;
ALTER TABLE cohort ADD CONSTRAINT cohort_key_shape CHECK (key ~ '^[a-z0-9_-]{1,40}$');
