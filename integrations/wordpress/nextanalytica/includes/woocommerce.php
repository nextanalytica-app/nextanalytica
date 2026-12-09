<?php
/**
 * WooCommerce orders as purchases, from the browser: on the order-received page, a paid order's number, total and
 * currency go to the tag once, so the purchase keeps the visit's channel. Not on `woocommerce_thankyou`, which a
 * block-based confirmation page runs only with its Additional Information block, and sometimes twice: the page is
 * recognized itself, and the order key in its address proves it is the buyer's. With a server key, the same script
 * tells the site when an ad blocker stopped the tag, and the server sends the order instead (orders-server.php).
 *
 * "How did you hear about us?" (spec 2026-11-20-ai-crawler-chain §6): when the store turns it on (Settings >
 * nextanalytica, off by default), the classic checkout has an optional field for it. The answer waits on the order
 * until the order-received page sends it with the tag as a `heard_from` event, then it is deleted from the order: it is
 * sent once and kept nowhere else. That page deletes it even when it can't send it (no tag on the page, or waiting for
 * a consent the buyer hasn't given). An answer whose page never loads is deleted by a daily clean-up once its order is
 * more than 24 hours old, and removing the plugin deletes any left (uninstall.php).
 */

if (!defined('ABSPATH')) {
	exit;
}

function nextanalytica_declare_compatibility() {
	if (class_exists('\Automattic\WooCommerce\Utilities\FeaturesUtil')) {
		\Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility('custom_order_tables', NEXTANALYTICA_FILE, true);
		\Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility('cart_checkout_blocks', NEXTANALYTICA_FILE, true);
	}
}
add_action('before_woocommerce_init', 'nextanalytica_declare_compatibility');

/** The order on this order-received page, when its key matches; else null. */
function nextanalytica_received_order() {
	if (!function_exists('is_order_received_page') || !is_order_received_page()) {
		return null;
	}
	$order = wc_get_order(absint(get_query_var('order-received')));
	// phpcs:ignore WordPress.Security.NonceVerification.Recommended -- the order key is the proof, as WooCommerce's own page uses it.
	$key = isset($_GET['key']) ? sanitize_text_field(wp_unslash($_GET['key'])) : '';
	if (!$order || $key === '' || !hash_equals($order->get_order_key(), $key)) {
		return null;
	}
	return $order;
}

function nextanalytica_order_received() {
	if (nextanalytica_key() === '') {
		return;
	}
	$order = nextanalytica_received_order();
	if (!$order || $order->get_meta('_nextanalytica_sent') || $order->get_meta('_nextanalytica_skip')) {
		return;
	}
	// waiting for consent, and the buyer said no or hasn't answered: neither the page nor the server sends it, also
	// when it's paid later (a bank transfer is unpaid here) or the tag isn't on this page
	if (nextanalytica_wait_for_consent() && function_exists('wp_has_consent') && !wp_has_consent('statistics')) {
		$order->update_meta_data('_nextanalytica_skip', time());
		$order->save();
		return;
	}
	if (!$order->is_paid() || !wp_script_is('nextanalytica', 'enqueued')) {
		return;
	}
	$beacon = nextanalytica_server_key() !== '' && !nextanalytica_server_paused()
		? array('url' => rest_url('nextanalytica/v1/undelivered'), 'order' => $order->get_id(), 'key' => $order->get_order_key())
		: null;
	wp_add_inline_script('nextanalytica', nextanalytica_order_js($order->get_order_number(), $order->get_total(), $order->get_currency(), $beacon), 'before');
	$order->update_meta_data('_nextanalytica_sent', time());
	$order->save();
}
add_action('wp_enqueue_scripts', 'nextanalytica_order_received', 7);

/** Whether the checkout asks: the store turned it on, and the site is connected, so the tag is there to send the answer. */
function nextanalytica_heard_from_on() {
	return nextanalytica_ask_heard_from() && nextanalytica_key() !== '';
}

/** The optional field, after the order notes. */
function nextanalytica_heard_from_field() {
	if (!nextanalytica_heard_from_on() || !function_exists('woocommerce_form_field')) {
		return;
	}
	woocommerce_form_field('nextanalytica_heard_from', array(
		'type' => 'text',
		'class' => array('form-row-wide'),
		'label' => __('How did you hear about us?', 'nextanalytica'),
		'required' => false,
		'maxlength' => 200,
	), '');
}
add_action('woocommerce_after_order_notes', 'nextanalytica_heard_from_field');

/** The answer, cleaned, waits on the new order for its order-received page. WooCommerce has checked the checkout's nonce. */
function nextanalytica_heard_from_save($order) {
	if (!nextanalytica_heard_from_on() || !isset($_POST['nextanalytica_heard_from'])) { // phpcs:ignore WordPress.Security.NonceVerification.Missing
		return;
	}
	$answer = nextanalytica_heard_from_answer(sanitize_text_field(wp_unslash($_POST['nextanalytica_heard_from']))); // phpcs:ignore WordPress.Security.NonceVerification.Missing
	if ($answer !== '') {
		$order->update_meta_data('_nextanalytica_heard_from', $answer);
	}
}
add_action('woocommerce_checkout_create_order', 'nextanalytica_heard_from_save', 10, 1);

/**
 * On the buyer's order-received page (nextanalytica_received_order), paid or not: the answer goes to the tag once, before
 * t.js as the order's call does, and is deleted from the order either way. Not sent without the tag on the page, or
 * while waiting for a consent the buyer hasn't given (as the order isn't).
 */
function nextanalytica_heard_from_received() {
	$order = nextanalytica_received_order();
	if (!$order) {
		return;
	}
	$answer = (string) $order->get_meta('_nextanalytica_heard_from');
	if ($answer === '') {
		return;
	}
	$refused = nextanalytica_wait_for_consent() && function_exists('wp_has_consent') && !wp_has_consent('statistics');
	$js = nextanalytica_heard_from_js($answer);
	if (!$refused && $js !== '' && wp_script_is('nextanalytica', 'enqueued')) {
		wp_add_inline_script('nextanalytica', $js, 'before');
	}
	$order->delete_meta_data('_nextanalytica_heard_from');
	$order->save();
}
add_action('wp_enqueue_scripts', 'nextanalytica_heard_from_received', 8);

/**
 * Once a day: the answers still on orders placed more than 24 hours ago (their order-received page never loaded), deleted
 * through WooCommerce's order query (nextanalytica_purge_query), so it works whether orders are in their own tables
 * (HPOS) or in posts. Only an order that still has an answer is changed and saved; a batch that removes nothing ends the
 * run (nextanalytica_purge_again).
 */
function nextanalytica_purge_heard_from() {
	if (!function_exists('wc_get_orders')) {
		return;
	}
	for ($batch = 0; ; $batch++) {
		$orders = wc_get_orders(nextanalytica_purge_query(time()));
		$removed = 0;
		foreach ($orders as $order) {
			if (!nextanalytica_has_heard_from($order->get_meta('_nextanalytica_heard_from'))) {
				continue;
			}
			$order->delete_meta_data('_nextanalytica_heard_from');
			$order->save();
			$removed++;
		}
		if (!nextanalytica_purge_again(count($orders), $removed, $batch)) {
			return;
		}
	}
}
add_action('nextanalytica_purge_heard_from', 'nextanalytica_purge_heard_from');

/**
 * The daily clean-up is scheduled while the plugin and WooCommerce are active (nextanalytica_purge_schedule); without
 * WooCommerce it is cleared, and deactivating the plugin unschedules it (nextanalytica.php).
 */
function nextanalytica_schedule_purge() {
	$do = nextanalytica_purge_schedule(class_exists('WooCommerce'), (bool) wp_next_scheduled('nextanalytica_purge_heard_from'));
	if ($do === 'schedule') {
		wp_schedule_event(time() + HOUR_IN_SECONDS, 'daily', 'nextanalytica_purge_heard_from');
	} elseif ($do === 'clear') {
		wp_clear_scheduled_hook('nextanalytica_purge_heard_from');
	}
}
add_action('init', 'nextanalytica_schedule_purge');
