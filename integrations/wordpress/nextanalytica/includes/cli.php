<?php
/** `wp nextanalytica`: an agent sets the plugin up without a browser. */

if (!defined('ABSPATH')) {
	exit;
}

/**
 * Connects this site to nextanalytica and reports its state.
 */
class Nextanalytica_CLI {
	/**
	 * Sets the project key; the tag is on every public page from now on.
	 *
	 * ## OPTIONS
	 *
	 * <project-key>
	 * : The project key, na_…, from nextanalytica (Tracking) or your agent's get_tag.
	 *
	 * [--[no-]wait-for-consent]
	 * : Count nothing until a visitor agrees (adds data-cookieless="off" to the tag), or count cookieless before.
	 * Left as it is when neither is given.
	 *
	 * ## EXAMPLES
	 *
	 *     wp nextanalytica set na_SDTrxafpzeO58tk2
	 */
	public function set($args, $assoc) {
		if (!nextanalytica_valid_key($args[0])) {
			WP_CLI::error('That isn\'t a project key. It starts with na_ and is in nextanalytica, under Tracking.');
		}
		nextanalytica_save_key($args[0]);
		if (isset($assoc['wait-for-consent'])) {
			update_option('nextanalytica_wait_for_consent', $assoc['wait-for-consent'] ? '1' : '');
		}
		WP_CLI::success('Connected. The tag is on every public page.');
	}

	/**
	 * Sets the server key, so AI crawler hits and the WooCommerce orders the browser couldn't send go from this server.
	 *
	 * ## OPTIONS
	 *
	 * <server-key>
	 * : The server key, nask_…, shown once in nextanalytica (Tracking > Keys).
	 *
	 * @subcommand server-key
	 */
	public function server_key($args) {
		if (!nextanalytica_valid_server_key($args[0])) {
			WP_CLI::error('That isn\'t a server key. It starts with nask_ and is shown once in nextanalytica, under Tracking > Keys.');
		}
		nextanalytica_save_server_key($args[0]);
		WP_CLI::success('Server key saved. Orders created from now on are covered.');
	}

	/**
	 * Shows the key, the settings and what the plugin found on this site.
	 */
	public function status() {
		$at = (int) get_option('nextanalytica_server_key_at', 0);
		$rows = array(
			'project key' => nextanalytica_key() ?: 'none',
			'wait for consent' => nextanalytica_wait_for_consent() ? 'yes' : 'no',
			'server key' => nextanalytica_server_key() ? 'set ' . gmdate('Y-m-d', $at) : 'none',
			'connected host' => get_option('nextanalytica_connected_host') ?: 'none',
			'this host' => nextanalytica_site_host() . ' (' . nextanalytica_current_host_state() . ')',
			'WooCommerce' => class_exists('WooCommerce') ? 'yes' : 'no',
			'WP Consent API' => function_exists('wp_has_consent') ? 'yes' : 'no',
			'orders not sent' => (string) (int) get_option('nextanalytica_failed_orders', 0),
		);
		foreach ($rows as $k => $v) {
			WP_CLI::line(str_pad($k . ':', 18) . $v);
		}
		if (nextanalytica_key() !== '' && nextanalytica_current_host_state() !== 'same') {
			WP_CLI::warning('This site\'s address changed since it was connected. Run `wp nextanalytica live-site` if this is the live site.');
		}
	}

	/**
	 * Marks this copy as the live site, after its address changed.
	 *
	 * @subcommand live-site
	 */
	public function live_site() {
		nextanalytica_confirm_live_site();
		WP_CLI::success('This is now the live site.');
	}

	/**
	 * Takes the tag off every page and forgets the project key.
	 */
	public function disconnect() {
		nextanalytica_disconnect();
		WP_CLI::success('Disconnected. The tag is off every page.');
	}
}

WP_CLI::add_command('nextanalytica', 'Nextanalytica_CLI');
