<?php
/**
 * The plugin's settings, in one place: the project key, "wait for consent", the server key (secret, never printed),
 * the host the site was connected on (a copy elsewhere pauses), how many orders couldn't be sent, and whether the
 * checkout asks "How did you hear about us?".
 */

if (!defined('ABSPATH')) {
	exit;
}

const NEXTANALYTICA_OPTIONS = array(
	'nextanalytica_project_key',
	'nextanalytica_wait_for_consent',
	'nextanalytica_server_key',
	'nextanalytica_server_key_at',
	'nextanalytica_connected_host',
	'nextanalytica_failed_orders',
	'nextanalytica_heard_from',
);

/** 1.0 kept the key as nextanalytica_token: copied once, then gone. */
function nextanalytica_migrate() {
	$old = get_option('nextanalytica_token');
	if ($old === false) {
		return;
	}
	if (nextanalytica_valid_key($old) && !get_option('nextanalytica_project_key')) {
		nextanalytica_save_key($old);
	}
	delete_option('nextanalytica_token');
}
add_action('plugins_loaded', 'nextanalytica_migrate');

/** The project key, or '' when none (or a broken one) is saved. */
function nextanalytica_key() {
	$k = get_option('nextanalytica_project_key', '');
	return nextanalytica_valid_key($k) ? $k : '';
}

function nextanalytica_wait_for_consent() {
	return get_option('nextanalytica_wait_for_consent') === '1';
}

/** "How did you hear about us?" at the WooCommerce checkout (woocommerce.php): off until the store turns it on. */
function nextanalytica_ask_heard_from() {
	return get_option('nextanalytica_heard_from') === '1';
}

/** The server key, or '' when none is saved. */
function nextanalytica_server_key() {
	$k = get_option('nextanalytica_server_key', '');
	return nextanalytica_valid_server_key($k) ? $k : '';
}

/**
 * The site's own host: the stored home address, which a staging copy's search-replace changes and which language
 * plugins (WPML, Polylang with languages on subdomains) leave alone, unlike the filtered home_url().
 */
function nextanalytica_site_host() {
	return nextanalytica_host((string) get_option('home'));
}

/** Saves a project key (from Connect, the form or WP-CLI) and the host it was connected on. */
function nextanalytica_save_key($key) {
	update_option('nextanalytica_project_key', $key);
	update_option('nextanalytica_connected_host', nextanalytica_site_host());
}

/** Saves a server key; orders created from now on are the server's to send. */
function nextanalytica_save_server_key($key) {
	if ($key !== nextanalytica_server_key()) {
		update_option('nextanalytica_server_key', $key, false);
		update_option('nextanalytica_server_key_at', time());
	}
}

function nextanalytica_remove_server_key() {
	delete_option('nextanalytica_server_key');
	delete_option('nextanalytica_server_key_at');
}

/** Off: no tag, and no server key, so nothing at all goes to nextanalytica. */
function nextanalytica_disconnect() {
	delete_option('nextanalytica_project_key');
	delete_option('nextanalytica_connected_host');
	nextanalytica_remove_server_key();
}

/** 'same', 'subdomain' or 'other': where this copy runs against the host it was connected on. */
function nextanalytica_current_host_state() {
	return nextanalytica_host_state((string) get_option('nextanalytica_connected_host', ''), nextanalytica_site_host());
}

/** The tag runs, except on a subdomain of the connected host (a staging copy the edge would count). Language subdomains are the same site (nextanalytica_site_host). */
function nextanalytica_active_on_this_host() {
	return nextanalytica_current_host_state() !== 'subdomain';
}

/** Server sends wait until an admin says this is the live site, on any host but the connected one. */
function nextanalytica_server_paused() {
	return nextanalytica_current_host_state() !== 'same';
}

/** This is the live site: the current host becomes the connected one. */
function nextanalytica_confirm_live_site() {
	update_option('nextanalytica_connected_host', nextanalytica_site_host());
}
