<?php
/**
 * Removing the plugin forgets its settings, the server key and the 1.0 key, stops the daily clean-up of "How did you
 * hear about us?" answers, and deletes every answer still waiting on an order: in WooCommerce's own order tables (HPOS)
 * and in posts, whichever the store uses. Orders keep their small "sent" marks.
 */
if (!defined('WP_UNINSTALL_PLUGIN')) {
	exit;
}
// options.php's NEXTANALYTICA_OPTIONS, and the 1.0 key
foreach (array('nextanalytica_project_key', 'nextanalytica_wait_for_consent', 'nextanalytica_server_key', 'nextanalytica_server_key_at', 'nextanalytica_connected_host', 'nextanalytica_failed_orders', 'nextanalytica_heard_from', 'nextanalytica_token') as $nextanalytica_option) {
	delete_option($nextanalytica_option);
}
wp_clear_scheduled_hook('nextanalytica_purge_heard_from');
delete_post_meta_by_key('_nextanalytica_heard_from');
global $wpdb;
$nextanalytica_orders_meta = $wpdb->prefix . 'wc_orders_meta';
if ($wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $wpdb->esc_like($nextanalytica_orders_meta))) === $nextanalytica_orders_meta) { // phpcs:ignore WordPress.DB.DirectDatabaseQuery
	$wpdb->query($wpdb->prepare('DELETE FROM %i WHERE meta_key = %s', $nextanalytica_orders_meta, '_nextanalytica_heard_from')); // phpcs:ignore WordPress.DB.DirectDatabaseQuery
}
