# The nextanalytica WordPress plugin

`nextanalytica/` is the plugin, as it ships: Connect (or a pasted project key) under **Settings** > **nextanalytica**, the
tag on every public page, consent from cookie banners through the WP Consent API, WooCommerce orders as purchases (from
the order-received page, and from the server with a server key), `wp nextanalytica` commands. Design:
`docs/superpowers/specs/2026-11-20-wordpress-plugin-design.md`; the docs page: `contents/docs/tracking/wordpress.mdx`.

- **Checks** (plain PHP, no WordPress): `php integrations/wordpress/tests/core-test.php`
- **In a real WordPress** with WooCommerce, the WP Consent API and two themes (WordPress Playground, Node, no Docker):
  `integrations/wordpress/e2e/run.sh`. Outgoing requests to nextanalytica are recorded by `e2e/na-e2e.php`, never sent.
- **Plugin Check** (what wordpress.org's reviewers run): its CLI can't read stdin under Playground, so start
  WordPress as `run.sh` does (or keep one running) and use **Tools** > **Plugin Check** on `nextanalytica`.
- **Connect against a local nextanalytica**: start the API and web locally, then add
  `--define NEXTANALYTICA_CONNECT_URL http://localhost:5173/connect` to the Playground server command.
- **The zip** for **Upload Plugin** or wordpress.org: `integrations/wordpress/build.sh [out-dir]`.
- **Listing files** for wordpress.org's `assets/` folder: `assets/` (icons, banners, screenshots 1 to 3, captioned in
  `readme.txt`).
- **Releasing**: people get the plugin from the public copy, `nextanalytica-app/wordpress-plugin`; see
  `docs/RUNBOOK.md`.
