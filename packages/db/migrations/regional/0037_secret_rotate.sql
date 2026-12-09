-- A source token its vendor rotates (the Shopify app's offline token, plan 2026-11-30-shopify-pixel-2): the worker
-- re-seals it in place, same id. The sync role may change the sealed value only; the restrictive policy keeps it to
-- source tokens, the row policies to its project.
GRANT UPDATE (sealed) ON secret TO sync;

-- Shopify's webhooks, answered by the App API: an uninstalled app's reason on its source (app/uninstalled), and the
-- shop's source gone with its sync state (shop/redact).
GRANT INSERT, UPDATE (last_error, last_error_at), DELETE ON source_sync TO app_api;
