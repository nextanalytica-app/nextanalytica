<?php
/**
 * Test helper for e2e/run.sh, mounted as a must-use plugin in WordPress Playground only (never shipped): outgoing
 * requests are recorded instead of sent, and `?na_e2e=<step>` runs one step of the run and prints JSON.
 */

add_filter('pre_http_request', function ($pre, $args, $url) {
	if (strpos($url, 't.nextanalytica.app') === false) {
		return $pre;
	}
	$log = get_option('na_e2e_http', array());
	$log[] = array('url' => $url, 'auth' => $args['headers']['Authorization'] ?? '', 'body' => json_decode($args['body'], true));
	update_option('na_e2e_http', $log);
	return array('headers' => array(), 'body' => '', 'response' => array('code' => (int) get_option('na_e2e_status', 202), 'message' => ''), 'cookies' => array(), 'filename' => null);
}, 10, 3);

add_filter('wp_get_consent_type', function ($type) {
	return get_option('na_e2e_consent_type') ?: $type;
});

// a language plugin (WPML, Polylang) with languages on subdomains: home_url() names the current language's host
add_filter('home_url', function ($url) {
	$lang = get_option('na_e2e_lang');
	return $lang ? preg_replace('#^(https?://)#', '$1' . $lang . '.', $url, 1) : $url;
});

add_action('wp_loaded', function () {
	if (!isset($_GET['na_e2e'])) {
		return;
	}
	$step = sanitize_key($_GET['na_e2e']);
	$id = isset($_GET['id']) ? absint($_GET['id']) : 0;
	$out = array();
	$meta = function ($o) {
		$o = wc_get_order($o->get_id());
		$m = array();
		foreach (array('_nextanalytica_sent', '_nextanalytica_skip', '_nextanalytica_server_sent', '_nextanalytica_beacon') as $k) {
			$m[$k] = (bool) $o->get_meta($k);
		}
		return $m;
	};
	$order = function ($paid, $via = 'checkout') {
		$product = wc_get_product((int) get_option('na_e2e_product'));
		$o = wc_create_order(array('created_via' => $via));
		$o->add_product($product, 1);
		$o->set_currency('EUR');
		$o->set_payment_method($paid ? 'cod' : 'cheque');
		$o->calculate_totals();
		$o->save();
		if ($paid) {
			$o->payment_complete();
		} else {
			$o->update_status('on-hold');
		}
		return wc_get_order($o->get_id());
	};
	switch ($step) {
		case 'setup':
			foreach (array_merge(NEXTANALYTICA_OPTIONS, array('na_e2e_http', 'na_e2e_status', 'na_e2e_consent_type', 'na_e2e_lang')) as $name) {
				delete_option($name);
			}
			WC_Install::create_pages();
			$p = new WC_Product_Simple();
			$p->set_name('Hoodie');
			$p->set_regular_price('49.90');
			$p->save();
			update_option('na_e2e_product', $p->get_id());
			update_option('woocommerce_currency', 'EUR');
			nextanalytica_save_key('na_SDTrxafpzeO58tk2');
			$out = array('key' => nextanalytica_key(), 'host' => get_option('nextanalytica_connected_host'));
			break;
		case 'set':
			foreach ($_GET as $k => $v) {
				if (strpos($k, 'opt_') === 0) {
					update_option(substr($k, 4), sanitize_text_field(wp_unslash($v)));
				}
			}
			delete_option('na_e2e_http');
			$out = array('ok' => true);
			break;
		case 'theme':
			switch_theme(sanitize_key($_GET['slug']));
			$out = array('theme' => get_stylesheet(), 'block' => wp_is_block_theme());
			break;
		case 'order':
			$o = $order(!isset($_GET['unpaid']), isset($_GET['admin']) ? 'admin' : 'checkout');
			$out = array('id' => $o->get_id(), 'number' => $o->get_order_number(), 'key' => $o->get_order_key(), 'url' => $o->get_checkout_order_received_url(), 'status' => $o->get_status());
			break;
		case 'paid':
			$o = wc_get_order($id);
			$o->update_status('processing');
			$out = array('scheduled' => as_has_scheduled_action('nextanalytica_check_order', array($id), 'nextanalytica'));
			break;
		case 'check':
			do_action('nextanalytica_check_order', $id);
			$out = array('http' => get_option('na_e2e_http', array()), 'meta' => $meta(wc_get_order($id)));
			break;
		case 'send':
			$out = array('scheduled' => as_has_scheduled_action('nextanalytica_send_order', array($id, (int) ($_GET['attempt'] ?? 1)), 'nextanalytica'));
			do_action('nextanalytica_send_order', $id, (int) ($_GET['attempt'] ?? 1));
			$out += array('http' => get_option('na_e2e_http', array()), 'meta' => $meta(wc_get_order($id)), 'failed' => (int) get_option('nextanalytica_failed_orders', 0));
			break;
		case 'state':
			set_transient('nextanalytica_state_1', sanitize_text_field(wp_unslash($_GET['value'])), 900);
			$out = array('ok' => true);
			break;
		case 'disconnect':
			nextanalytica_disconnect();
			$out = array('key' => nextanalytica_key(), 'server_key' => nextanalytica_server_key());
			break;
		case 'meta':
			$o = wc_get_order($id);
			$out = $meta($o) + array('may_send' => nextanalytica_server_may_send($o), 'paused' => nextanalytica_server_paused(), 'via' => $o->get_created_via(), 'paid' => $o->is_paid(), 'age' => time() - $o->get_date_created()->getTimestamp(), 'key_at' => get_option('nextanalytica_server_key_at'));
			break;
	}
	wp_send_json($out);
});
