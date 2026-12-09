<?php
/**
 * Settings > nextanalytica: Connect (or paste a project key), then "wait for consent", the server key (AI crawler hits,
 * and with WooCommerce the orders the browser can't send) and, with WooCommerce, "How did you hear about us?". A notice
 * on every admin screen when this copy of the site runs on another host than the one it was connected on.
 */

if (!defined('ABSPATH')) {
	exit;
}

function nextanalytica_admin_menu() {
	add_options_page('nextanalytica', 'nextanalytica', 'manage_options', 'nextanalytica', 'nextanalytica_settings_page');
}
add_action('admin_menu', 'nextanalytica_admin_menu');

function nextanalytica_action_links($links) {
	array_unshift($links, '<a href="' . esc_url(nextanalytica_settings_url()) . '">' . esc_html__('Settings', 'nextanalytica') . '</a>');
	return $links;
}
add_filter('plugin_action_links_' . plugin_basename(NEXTANALYTICA_FILE), 'nextanalytica_action_links');

/** Every form posts to admin-post.php with its own action and nonce, from an admin. */
function nextanalytica_check_post($action) {
	if (!current_user_can('manage_options')) {
		wp_die(esc_html__('You can\'t change this site\'s settings.', 'nextanalytica'), 403);
	}
	check_admin_referer($action);
}

function nextanalytica_save_settings() {
	nextanalytica_check_post('nextanalytica_settings');
	// phpcs:disable WordPress.Security.NonceVerification.Missing -- checked in nextanalytica_check_post.
	if (isset($_POST['nextanalytica_project_key'])) {
		$key = trim(sanitize_text_field(wp_unslash($_POST['nextanalytica_project_key'])));
		if (!nextanalytica_valid_key($key)) {
			nextanalytica_back('bad_key');
		}
		nextanalytica_save_key($key);
	}
	if (isset($_POST['nextanalytica_settings_form'])) {
		update_option('nextanalytica_wait_for_consent', empty($_POST['nextanalytica_wait_for_consent']) ? '' : '1');
		if (isset($_POST['nextanalytica_heard_from_form'])) {
			update_option('nextanalytica_heard_from', empty($_POST['nextanalytica_heard_from']) ? '0' : '1');
		}
		$server = isset($_POST['nextanalytica_server_key']) ? trim(sanitize_text_field(wp_unslash($_POST['nextanalytica_server_key']))) : '';
		if ($server !== '') {
			if (!nextanalytica_valid_server_key($server)) {
				nextanalytica_back('bad_server_key');
			}
			nextanalytica_save_server_key($server);
		}
	}
	// phpcs:enable
	nextanalytica_back('saved');
}
add_action('admin_post_nextanalytica_settings', 'nextanalytica_save_settings');

function nextanalytica_post_disconnect() {
	nextanalytica_check_post('nextanalytica_disconnect');
	nextanalytica_disconnect();
	nextanalytica_back('disconnected');
}
add_action('admin_post_nextanalytica_disconnect', 'nextanalytica_post_disconnect');

function nextanalytica_post_remove_server_key() {
	nextanalytica_check_post('nextanalytica_remove_server_key');
	nextanalytica_remove_server_key();
	nextanalytica_back('saved');
}
add_action('admin_post_nextanalytica_remove_server_key', 'nextanalytica_post_remove_server_key');

function nextanalytica_post_live_site() {
	nextanalytica_check_post('nextanalytica_live_site');
	nextanalytica_confirm_live_site();
	nextanalytica_back('live_site');
}
add_action('admin_post_nextanalytica_live_site', 'nextanalytica_post_live_site');

/** A small form that posts one action, as a button. */
function nextanalytica_button_form($action, $label, $class = 'button', $confirm = '') {
	echo '<form method="post" action="' . esc_url(admin_url('admin-post.php')) . '" style="display:inline"' . ($confirm ? ' onsubmit="return confirm(' . esc_attr(wp_json_encode($confirm)) . ')"' : '') . '>';
	echo '<input type="hidden" name="action" value="' . esc_attr($action) . '">';
	wp_nonce_field($action);
	echo '<button type="submit" class="' . esc_attr($class) . '">' . esc_html($label) . '</button></form>';
}

function nextanalytica_messages() {
	return array(
		'connected' => array('success', __('Connected. The tag is on every public page.', 'nextanalytica')),
		'saved' => array('success', __('Saved.', 'nextanalytica')),
		'disconnected' => array('success', __('Disconnected. The tag is off every page.', 'nextanalytica')),
		'live_site' => array('success', __('This is now the live site. Orders are sent from here again.', 'nextanalytica')),
		'cancelled' => array('warning', __('Connecting was cancelled.', 'nextanalytica')),
		'bad_state' => array('error', __('That connection didn\'t come from this site. Try Connect again.', 'nextanalytica')),
		'too_long' => array('error', __('This site\'s address is too long to connect with the button. Paste the project key instead.', 'nextanalytica')),
		'bad_key' => array('error', __('That isn\'t a project key. It starts with na_ and is in nextanalytica, under Tracking.', 'nextanalytica')),
		'bad_server_key' => array('error', __('That isn\'t a server key. It starts with nask_ and is shown once in nextanalytica, under Tracking > Keys.', 'nextanalytica')),
	);
}

/** On every admin screen: this copy runs on another host than the one it was connected on. */
function nextanalytica_host_notice() {
	if (!current_user_can('manage_options') || nextanalytica_key() === '' || nextanalytica_current_host_state() === 'same') {
		return;
	}
	$sub = nextanalytica_current_host_state() === 'subdomain';
	echo '<div class="notice notice-warning"><p><strong>nextanalytica:</strong> ';
	echo esc_html(sprintf(
		/* translators: 1: the host the site was connected on, 2: the host it runs on now */
		__('This site\'s address changed since it was connected (%1$s, now %2$s).', 'nextanalytica'),
		get_option('nextanalytica_connected_host'),
		nextanalytica_site_host()
	)) . ' ';
	echo esc_html($sub
		? __('The tag and orders are paused here, so a staging copy doesn\'t count as your site.', 'nextanalytica')
		: __('Orders are paused here until you confirm this is the live site.', 'nextanalytica'));
	echo '</p><p>';
	nextanalytica_button_form('nextanalytica_live_site', __('This is the live site', 'nextanalytica'), 'button button-primary');
	echo '</p></div>';
}
add_action('admin_notices', 'nextanalytica_host_notice');

function nextanalytica_settings_page() {
	if (!current_user_can('manage_options')) {
		return;
	}
	$key = nextanalytica_key();
	$post = esc_url(admin_url('admin-post.php'));
	echo '<div class="wrap"><h1>nextanalytica</h1>';

	// phpcs:ignore WordPress.Security.NonceVerification.Recommended -- a message code to show, nothing changes.
	$msg = isset($_GET['na_msg']) ? sanitize_key(wp_unslash($_GET['na_msg'])) : '';
	$messages = nextanalytica_messages();
	if (isset($messages[$msg])) {
		echo '<div class="notice notice-' . esc_attr($messages[$msg][0]) . ' is-dismissible"><p>' . esc_html($messages[$msg][1]) . '</p></div>';
	}

	if ($key === '') {
		echo '<p>' . esc_html__('nextanalytica counts your site\'s visits, without cookies until a visitor agrees, and your agent reads the numbers.', 'nextanalytica') . '</p>';
		echo '<p>';
		nextanalytica_button_form('nextanalytica_connect', __('Connect nextanalytica', 'nextanalytica'), 'button button-primary button-hero');
		echo '</p>';
		echo '<p class="description">' . esc_html(sprintf(
			/* translators: %s: this site's address */
			__('Connect opens nextanalytica, where you sign in and choose the project for %s. It sends nextanalytica this site\'s address and brings back the project key.', 'nextanalytica'),
			home_url('/')
		)) . '</p>';
		echo '<details style="margin-top:2em"><summary>' . esc_html__('Paste a project key instead', 'nextanalytica') . '</summary>';
		echo '<form method="post" action="' . $post . '"><input type="hidden" name="action" value="nextanalytica_settings">'; // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- escaped above.
		wp_nonce_field('nextanalytica_settings');
		echo '<p><label for="nextanalytica_project_key">' . esc_html__('Project key', 'nextanalytica') . '</label><br>';
		echo '<input id="nextanalytica_project_key" name="nextanalytica_project_key" type="text" class="regular-text code" autocomplete="off" spellcheck="false" placeholder="na_…"></p>';
		echo '<p class="description">' . esc_html__('In nextanalytica, under Tracking. Your agent can also set it: wp nextanalytica set na_…', 'nextanalytica') . '</p>';
		submit_button(__('Save', 'nextanalytica'));
		echo '</form></details></div>';
		return;
	}

	echo '<p>' . wp_kses(sprintf(
		/* translators: %s: the project key */
		__('Connected to project <code>%s</code>. The tag is on every public page.', 'nextanalytica'),
		esc_html($key)
	), array('code' => array())) . ' ';
	nextanalytica_button_form('nextanalytica_disconnect', __('Disconnect', 'nextanalytica'), 'button-link', __('Disconnect nextanalytica? The tag comes off every page.', 'nextanalytica'));
	echo '</p>';

	echo '<form method="post" action="' . $post . '"><input type="hidden" name="action" value="nextanalytica_settings"><input type="hidden" name="nextanalytica_settings_form" value="1">'; // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- escaped above.
	wp_nonce_field('nextanalytica_settings');
	echo '<table class="form-table" role="presentation"><tr><th scope="row">' . esc_html__('Consent', 'nextanalytica') . '</th><td><label>';
	echo '<input type="checkbox" name="nextanalytica_wait_for_consent" value="1"' . checked(nextanalytica_wait_for_consent(), true, false) . '> ';
	echo esc_html__('Count nothing until a visitor agrees', 'nextanalytica') . '</label>';
	echo '<p class="description">' . esc_html(function_exists('wp_has_consent')
		? __('Your cookie banner\'s answer reaches nextanalytica through the WP Consent API.', 'nextanalytica')
		: __('Off, visits are counted without cookies until a visitor agrees. Tell the tag the answer with window.nextanalytica.consent(true).', 'nextanalytica')) . '</p></td></tr>';

	// the server key: AI crawler hits on any site, and with WooCommerce the orders the browser can't send
	$server = nextanalytica_server_key();
	echo '<tr><th scope="row"><label for="nextanalytica_server_key">' . esc_html__('Server key (optional)', 'nextanalytica') . '</label></th><td>';
	echo '<input id="nextanalytica_server_key" name="nextanalytica_server_key" type="password" class="regular-text code" autocomplete="off" spellcheck="false" placeholder="' . esc_attr($server ? 'nask_…' . substr($server, -4) : 'nask_…') . '">';
	echo '<p class="description">' . esc_html__('With it, the requests of AI crawlers such as ChatGPT-User and ClaudeBot, which never run the tag, are sent from this site\'s server after the page is served. People never wait for it. Pages served from a full-page cache are not seen: use the Cloudflare Worker for those sites. In nextanalytica, under Tracking > Keys. A new server key stops the old one.', 'nextanalytica') . '</p>';
	if (class_exists('WooCommerce')) {
		echo '<p class="description">' . esc_html__('WooCommerce: orders paid later (bank transfer, cash on delivery) and orders an ad blocker kept from the tag are sent from this site\'s server too.', 'nextanalytica') . '</p>';
		$failed = (int) get_option('nextanalytica_failed_orders', 0);
		if ($failed > 0) {
			echo '<p class="description" style="color:#b32d2e">' . esc_html(sprintf(
				/* translators: %d: how many orders */
				_n('%d order couldn\'t be sent.', '%d orders couldn\'t be sent.', $failed, 'nextanalytica'),
				$failed
			)) . '</p>';
		}
	}
	echo '</td></tr>';

	if (class_exists('WooCommerce')) {
		echo '<tr><th scope="row">' . esc_html__('How did you hear about us?', 'nextanalytica') . '</th><td><label>';
		echo '<input type="hidden" name="nextanalytica_heard_from_form" value="1">';
		echo '<input type="checkbox" name="nextanalytica_heard_from" value="1"' . checked(nextanalytica_ask_heard_from(), true, false) . '> ';
		echo esc_html__('Ask at checkout', 'nextanalytica') . '</label>';
		echo '<p class="description">' . esc_html__('Ask buyers this in an optional field at checkout (the classic checkout, not the Checkout block). Each answer is sent once from the order-received page, then deleted from the order. A daily clean-up deletes any answer still on an order placed more than 24 hours ago, whether WooCommerce keeps orders in its own tables or as posts, and removing the plugin deletes any left. Your agent counts the people whose answer names an AI assistant, such as ChatGPT.', 'nextanalytica') . '</p></td></tr>';
	}
	echo '</table>';
	submit_button(__('Save', 'nextanalytica'));
	echo '</form>';
	if (nextanalytica_server_key() !== '') {
		nextanalytica_button_form('nextanalytica_remove_server_key', __('Remove the server key', 'nextanalytica'), 'button-link button-link-delete');
	}
	echo '</div>';
}
