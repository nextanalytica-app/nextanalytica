-- Vendor tags (Settings → Tags, docs/superpowers/specs/2026-11-17-vendor-tags-design.md): which standard vendor tags
-- the nextanalytica tag loads, by id only (GA4 `ga`, Google Ads `aw`, Meta Pixel `fb`), and whether they wait for the
-- visitor's yes (`w`, the default). Checked by the API against config-check.ts before it's written; the edge entry
-- carries it as the tracker config's `vd`. NULL: none switched on.
ALTER TABLE project ADD COLUMN vendor_tags jsonb, ADD COLUMN vendor_tags_at timestamptz;
