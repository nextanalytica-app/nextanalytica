<?php
/**
 * The tag on every public page: t.js, enqueued in the head with `async`, with the line's attributes added for that
 * handle only, so the page carries exactly the attributes `get_tag` gives. Before it, the stand-in that keeps calls
 * (consent, orders) until t.js arrives. Inline scripts go before t.js, never after: an "after" script would make
 * WordPress drop the async loading.
 */

if (!defined('ABSPATH')) {
	exit;
}

function nextanalytica_enqueue_tag() {
	$key = nextanalytica_key();
	if ($key === '' || !nextanalytica_active_on_this_host() || !apply_filters('nextanalytica_print_tag', true)) {
		return;
	}
	wp_enqueue_script('nextanalytica', NEXTANALYTICA_TAG_SRC, array(), null, array('strategy' => 'async', 'in_footer' => false)); // phpcs:ignore WordPress.WP.EnqueuedResourceParameters.MissingVersion -- the service's own script, versioned by the service.
	wp_add_inline_script('nextanalytica', nextanalytica_stub_js(), 'before');
}
add_action('wp_enqueue_scripts', 'nextanalytica_enqueue_tag', 5);

function nextanalytica_script_tag($tag, $handle) {
	if ($handle !== 'nextanalytica' || strpos($tag, NEXTANALYTICA_TAG_SRC) === false) {
		return $tag;
	}
	return nextanalytica_with_attributes($tag, nextanalytica_tag_attributes(nextanalytica_key(), nextanalytica_wait_for_consent()));
}
add_filter('script_loader_tag', 'nextanalytica_script_tag', 10, 2);
