<?php
/**
 * Plugin Name:       nextanalytica
 * Plugin URI:        https://nextanalytica.app/docs/tracking/wordpress
 * Description:       Connect your site to nextanalytica in a few clicks: the tag on every public page, consent from your cookie banner, WooCommerce orders as purchases, an optional "How did you hear about us?" at checkout, and AI crawler hits with a server key. Your agent reads the numbers.
 * Version:           1.2.2
 * Requires at least: 6.3
 * Requires PHP:      7.4
 * Author:            nextanalytica
 * Author URI:        https://nextanalytica.app
 * License:           GPL-2.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       nextanalytica
 */

if (!defined('ABSPATH')) {
	exit;
}

define('NEXTANALYTICA_VERSION', '1.2.2');
define('NEXTANALYTICA_FILE', __FILE__);

require_once __DIR__ . '/includes/core.php';
require_once __DIR__ . '/includes/options.php';
require_once __DIR__ . '/includes/tag.php';
require_once __DIR__ . '/includes/consent.php';
require_once __DIR__ . '/includes/woocommerce.php';
require_once __DIR__ . '/includes/orders-server.php';
require_once __DIR__ . '/includes/crawlers.php';
if (is_admin()) {
	require_once __DIR__ . '/includes/connect.php';
	require_once __DIR__ . '/includes/admin.php';
}
if (defined('WP_CLI') && WP_CLI) {
	require_once __DIR__ . '/includes/cli.php';
}

/** Deactivating stops the daily clean-up of "How did you hear about us?" answers; it is scheduled again on the first page load after reactivating. */
function nextanalytica_deactivate() {
	wp_clear_scheduled_hook('nextanalytica_purge_heard_from');
}
register_deactivation_hook(__FILE__, 'nextanalytica_deactivate');
