<?php
/**
 * Cookie banners through the WP Consent API (Complianz, CookieYes, Cookiebot's plugin and others): the plugin says it
 * follows the API, and a small script passes the visitor's statistics answer to the tag.
 */

if (!defined('ABSPATH')) {
	exit;
}

add_filter('wp_consent_api_registered_' . plugin_basename(NEXTANALYTICA_FILE), '__return_true');

function nextanalytica_consent_script() {
	if (function_exists('wp_has_consent') && wp_script_is('nextanalytica', 'enqueued')) {
		wp_add_inline_script('nextanalytica', nextanalytica_consent_js(), 'before');
	}
}
add_action('wp_enqueue_scripts', 'nextanalytica_consent_script', 6);
