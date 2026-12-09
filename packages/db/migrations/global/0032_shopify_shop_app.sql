-- Which of our Shopify apps holds a shop's link (its Client ID). A shop can have two of ours, an early shop's custom app
-- beside the public one, and Shopify sends each app's app/uninstalled and shop/redact on its own: only the app that holds
-- the link stops the source or erases the shop. Empty for links made before this column: any of our apps then counts.
ALTER TABLE shopify_shop ADD COLUMN client_id text;
