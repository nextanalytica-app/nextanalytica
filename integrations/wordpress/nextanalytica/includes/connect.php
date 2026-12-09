<?php
/**
 * "Connect nextanalytica": the button sends the admin to nextanalytica with a one-time state; nextanalytica sends the
 * browser back to the settings page with the project key and the same state. Only the admin who started it, within
 * 15 minutes, with that state, can finish it; the state is gone after one try.
 */

if (!defined('ABSPATH')) {
	exit;
}

const NEXTANALYTICA_STATE_TTL = 900;

function nextanalytica_settings_url($args = array()) {
	return add_query_arg($args, admin_url('options-general.php?page=nextanalytica'));
}

/** Back to the settings page with one of the page's messages. */
function nextanalytica_back($msg) {
	wp_safe_redirect(nextanalytica_settings_url(array('na_msg' => $msg)));
	exit;
}

function nextanalytica_allow_connect_host($hosts) {
	$hosts[] = (string) wp_parse_url(NEXTANALYTICA_CONNECT_URL, PHP_URL_HOST);
	return $hosts;
}

function nextanalytica_start_connect() {
	if (!current_user_can('manage_options')) {
		wp_die(esc_html__('You can\'t change this site\'s settings.', 'nextanalytica'), 403);
	}
	check_admin_referer('nextanalytica_connect');
	$state = nextanalytica_new_state();
	$url = nextanalytica_connect_url(home_url('/'), nextanalytica_settings_url(), $state);
	if ($url === '') {
		nextanalytica_back('too_long');
	}
	set_transient('nextanalytica_state_' . get_current_user_id(), $state, NEXTANALYTICA_STATE_TTL);
	add_filter('allowed_redirect_hosts', 'nextanalytica_allow_connect_host');
	wp_safe_redirect($url);
	exit;
}
add_action('admin_post_nextanalytica_connect', 'nextanalytica_start_connect');

/** The way back from nextanalytica, on the settings page: checked, saved, then the key leaves the address bar. */
function nextanalytica_finish_connect() {
	// phpcs:disable WordPress.Security.NonceVerification.Recommended -- the one-time state is this request's nonce.
	if (!isset($_GET['page'], $_GET['state']) || $_GET['page'] !== 'nextanalytica' || !current_user_can('manage_options')) {
		return;
	}
	$name = 'nextanalytica_state_' . get_current_user_id();
	$expected = get_transient($name);
	delete_transient($name);
	$state = sanitize_text_field(wp_unslash($_GET['state']));
	if (!is_string($expected) || $expected === '' || !hash_equals($expected, $state)) {
		nextanalytica_back('bad_state');
	}
	if (isset($_GET['na_error'])) {
		nextanalytica_back('cancelled');
	}
	$key = isset($_GET['na_key']) ? sanitize_text_field(wp_unslash($_GET['na_key'])) : '';
	// phpcs:enable
	if (!nextanalytica_valid_key($key)) {
		nextanalytica_back('bad_state');
	}
	nextanalytica_save_key($key);
	nextanalytica_back('connected');
}
add_action('admin_init', 'nextanalytica_finish_connect');
