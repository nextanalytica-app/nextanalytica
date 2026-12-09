<?php
/**
 * WooCommerce orders from the site's server, with a server key: what the browser couldn't send. A storefront order
 * paid later (bank transfer, cash on delivery) is checked 30 minutes after it's paid and sent if the order-received
 * page didn't send it; an order whose page found the tag blocked is sent at once. Up to 3 tries, then counted as not
 * sent on the settings page. Paused on a copy of the site on another host (options.php).
 */

if (!defined('ABSPATH')) {
	exit;
}

const NEXTANALYTICA_CHECK_AFTER = 1800;
const NEXTANALYTICA_RETRY_AFTER = 300;
const NEXTANALYTICA_TRIES = 3;

/** An order the server may send, while connected: a storefront order, created after the server key was saved, not sent or skipped. */
function nextanalytica_server_may_send($order) {
	if (!$order || nextanalytica_key() === '' || nextanalytica_server_key() === '' || nextanalytica_server_paused() || !$order->is_paid()) {
		return false;
	}
	if (!in_array($order->get_created_via(), array('checkout', 'store-api'), true)) {
		return false;
	}
	$created = $order->get_date_created();
	if (!$created || $created->getTimestamp() < (int) get_option('nextanalytica_server_key_at', 0)) {
		return false;
	}
	return !$order->get_meta('_nextanalytica_server_sent') && !$order->get_meta('_nextanalytica_skip');
}

function nextanalytica_schedule($hook, $args, $delay) {
	if (!function_exists('as_schedule_single_action')) {
		return;
	}
	if (function_exists('as_has_scheduled_action') ? as_has_scheduled_action($hook, $args, 'nextanalytica') : as_next_scheduled_action($hook, $args, 'nextanalytica')) {
		return;
	}
	as_schedule_single_action(time() + $delay, $hook, $args, 'nextanalytica');
}

function nextanalytica_order_paid($order_id) {
	if (nextanalytica_server_may_send(wc_get_order($order_id))) {
		nextanalytica_schedule('nextanalytica_check_order', array((int) $order_id), NEXTANALYTICA_CHECK_AFTER);
	}
}
add_action('woocommerce_order_status_processing', 'nextanalytica_order_paid');
add_action('woocommerce_order_status_completed', 'nextanalytica_order_paid');

/** 30 minutes on: sent by the order-received page already? Then nothing. */
function nextanalytica_check_order($order_id) {
	$order = wc_get_order($order_id);
	if (nextanalytica_server_may_send($order) && !$order->get_meta('_nextanalytica_sent')) {
		nextanalytica_send_order($order_id, 1);
	}
}
add_action('nextanalytica_check_order', 'nextanalytica_check_order');

function nextanalytica_send_order($order_id, $attempt = 1) {
	$order = wc_get_order($order_id);
	if (!nextanalytica_server_may_send($order)) {
		return;
	}
	$paid = $order->get_date_paid();
	$user = $order->get_customer_id() ? 'wc_customer_' . $order->get_customer_id() : 'wc_order_' . $order->get_order_number();
	$event = nextanalytica_server_event($user, $order->get_order_number(), $order->get_total(), $order->get_currency(), $paid ? $paid->getTimestamp() : time());
	$res = wp_remote_post(NEXTANALYTICA_SERVER_URL, array(
		'timeout' => 10,
		'headers' => array('Authorization' => 'Bearer ' . nextanalytica_server_key(), 'Content-Type' => 'application/json'),
		'body' => wp_json_encode(array('events' => array($event))),
	));
	$code = is_wp_error($res) ? 0 : (int) wp_remote_retrieve_response_code($res);
	if ($code >= 200 && $code < 300) {
		$order->update_meta_data('_nextanalytica_server_sent', time());
		$order->update_meta_data('_nextanalytica_sent', time());
		$order->save();
		return;
	}
	if ($attempt < NEXTANALYTICA_TRIES) {
		nextanalytica_schedule('nextanalytica_send_order', array((int) $order_id, $attempt + 1), NEXTANALYTICA_RETRY_AFTER);
	} else {
		update_option('nextanalytica_failed_orders', (int) get_option('nextanalytica_failed_orders', 0) + 1);
	}
}
add_action('nextanalytica_send_order', 'nextanalytica_send_order', 10, 2);

/**
 * The order-received page found the tag blocked: the buyer's page (its order key proves it) asks once, within an hour
 * of the order, and the server sends it now. Always 204, so the route tells nobody anything about orders.
 */
function nextanalytica_undelivered(WP_REST_Request $req) {
	$order = function_exists('wc_get_order') ? wc_get_order(absint($req->get_param('order'))) : null;
	$key = (string) $req->get_param('key');
	if ($order && $key !== '' && hash_equals($order->get_order_key(), $key) && !$order->get_meta('_nextanalytica_beacon')
		&& $order->get_date_created() && time() - $order->get_date_created()->getTimestamp() < HOUR_IN_SECONDS
		&& nextanalytica_server_may_send($order)) {
		$order->update_meta_data('_nextanalytica_beacon', time());
		$order->delete_meta_data('_nextanalytica_sent');
		$order->save();
		nextanalytica_schedule('nextanalytica_send_order', array((int) $order->get_id(), 1), 0);
	}
	return new WP_REST_Response(null, 204);
}

function nextanalytica_rest_routes() {
	register_rest_route('nextanalytica/v1', '/undelivered', array(
		'methods' => 'POST',
		'callback' => 'nextanalytica_undelivered',
		'permission_callback' => '__return_true', // the order key is the check, inside
		'args' => array(
			'order' => array('type' => 'integer', 'required' => true),
			'key' => array('type' => 'string', 'required' => true),
		),
	));
}
add_action('rest_api_init', 'nextanalytica_rest_routes');
