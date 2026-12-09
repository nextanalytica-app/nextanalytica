<?php
/**
 * Sends AI crawler hits to nextanalytica (the read-visit-money chain, sender "wordpress"). When a request whose user agent
 * is an AI bot's (nextanalytica_is_ai_crawler) has been answered, one hit goes to `POST /b` with the project's server key
 * (nextanalytica_server_key). Any other request is never sent, so people never wait on it. For the bot's request, the
 * response is finished first where PHP can (`fastcgi_finish_request` under PHP-FPM, `litespeed_finish_request` under
 * LiteSpeed); elsewhere the bot's own response can wait up to the send's half-second timeout. The send never raises.
 * Paused, as the server's order sends are, on a copy of the site on another host (nextanalytica_server_paused). A page
 * served from a full-page cache never reaches PHP, so it is never seen (see the readme). Behind Cloudflare, the bot's
 * address is Cloudflare's `CF-Connecting-IP` (nextanalytica_client_ip).
 */

if (!defined('ABSPATH')) {
	exit;
}

function nextanalytica_send_crawl() {
	try {
		$ua = isset($_SERVER['HTTP_USER_AGENT']) ? sanitize_text_field(wp_unslash($_SERVER['HTTP_USER_AGENT'])) : '';
		if (is_admin() || !nextanalytica_is_ai_crawler($ua)) {
			return;
		}
		$key = nextanalytica_server_key();
		if ($key === '' || nextanalytica_server_paused()) {
			return;
		}
		$host = wp_parse_url(home_url(), PHP_URL_HOST);
		$path = isset($_SERVER['REQUEST_URI']) ? (string) wp_parse_url(esc_url_raw(wp_unslash($_SERVER['REQUEST_URI'])), PHP_URL_PATH) : '/';
		$ip = nextanalytica_client_ip(isset($_SERVER['REMOTE_ADDR']) ? sanitize_text_field(wp_unslash($_SERVER['REMOTE_ADDR'])) : '', isset($_SERVER['HTTP_CF_CONNECTING_IP']) ? sanitize_text_field(wp_unslash($_SERVER['HTTP_CF_CONNECTING_IP'])) : '');
		$body = nextanalytica_crawl_payload((string) $host, $path, (int) http_response_code(), $ua, $ip, (int) round(microtime(true) * 1000), NEXTANALYTICA_VERSION);
		// the bot gets its whole response before the send starts, where the server allows it
		if (function_exists('fastcgi_finish_request')) {
			fastcgi_finish_request();
		} elseif (function_exists('litespeed_finish_request')) {
			litespeed_finish_request();
		}
		wp_remote_post(NEXTANALYTICA_CRAWL_URL, array(
			'blocking' => false,
			'timeout' => 0.5,
			'headers' => array('Authorization' => 'Bearer ' . $key, 'Content-Type' => 'application/json'),
			'body' => $body,
		));
	} catch (\Throwable $e) {
		// A failed send is dropped; the site is never affected.
	}
}
// last on shutdown, after WordPress has flushed its output (priority 1) and every other shutdown hook has run
add_action('shutdown', 'nextanalytica_send_crawl', PHP_INT_MAX);
