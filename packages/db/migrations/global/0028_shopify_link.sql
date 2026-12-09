-- Linking a Shopify shop to a project (plan 2026-11-30-shopify-pixel-2): the Connect screen mints a one-time code for a
-- signed-in member, a project and a shop; the app's page in Shopify admin hands it back with the shop's session token
-- within ten minutes. Only the code's SHA-256 is kept. The App API's only.
CREATE TABLE shopify_link_code (
  code_hash   text PRIMARY KEY,
  project_id  uuid NOT NULL REFERENCES project_registry(project_id) ON DELETE CASCADE,
  member_id   uuid NOT NULL REFERENCES member(id),
  shop        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, DELETE ON shopify_link_code TO app_api;

-- Which project a shop is linked to, for the app's page and Shopify's webhooks (which name only the shop): one project
-- per shop. Written at link, removed at unlink and at shop/redact.
CREATE TABLE shopify_shop (
  shop        text PRIMARY KEY,
  project_id  uuid NOT NULL REFERENCES project_registry(project_id) ON DELETE CASCADE,
  linked_at   timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON shopify_shop TO app_api;

-- Every project a shop was ever linked to, until Shopify's shop/redact: a customer's or the shop's redaction reaches
-- each, even after the shop moved to another project or was unlinked.
CREATE TABLE shopify_shop_project (
  shop        text NOT NULL,
  project_id  uuid NOT NULL REFERENCES project_registry(project_id) ON DELETE CASCADE,
  PRIMARY KEY (shop, project_id)
);
GRANT SELECT, INSERT, DELETE ON shopify_shop_project TO app_api;
