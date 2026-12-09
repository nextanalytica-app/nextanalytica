<?php
/**
 * The plugin's pure parts: the keys' shapes, the tag's attributes, the small scripts it prints, the server event, the
 * Connect address and the site's host, a buyer's answer to "How did you hear about us?" and its daily clean-up, and the
 * AI crawler parts. No WordPress functions here, so `php tests/core-test.php` (beside the plugin's folder) checks them
 * alone.
 */

if (!defined('ABSPATH')) {
	exit;
}

define('NEXTANALYTICA_TAG_SRC', 'https://t.nextanalytica.app/t.js');
define('NEXTANALYTICA_SERVER_URL', 'https://t.nextanalytica.app/s');
/** Where AI crawler hits go (crawlers.php), with the server key. */
define('NEXTANALYTICA_CRAWL_URL', 'https://t.nextanalytica.app/b');
if (!defined('NEXTANALYTICA_CONNECT_URL')) {
	/** Where Connect goes; a local copy of nextanalytica can be named in wp-config.php for development. */
	define('NEXTANALYTICA_CONNECT_URL', 'https://nextanalytica.app/connect');
}
/** The longest settings address Connect takes back (the web app refuses longer ones). */
define('NEXTANALYTICA_RETURN_MAX', 300);

/** A project key from nextanalytica (Tracking): na_ and 8 to 64 letters, digits, _ or -. */
function nextanalytica_valid_key($key) {
	return is_string($key) && preg_match('/^na_[A-Za-z0-9_-]{8,64}$/', $key) === 1;
}

/**
 * A server key (Tracking, Keys; the same one Segment and RudderStack use): nask_ and 20 to 64 letters, digits, _ or -,
 * as the edge checks it. `D`: a trailing newline is no part of a key.
 */
function nextanalytica_valid_server_key($key) {
	return is_string($key) && preg_match('/^nask_[A-Za-z0-9_-]{20,64}$/D', $key) === 1;
}

/** The attributes `t.js` reads from its own line, exactly as `get_tag` writes them. */
function nextanalytica_tag_attributes($key, $wait_for_consent) {
	$a = array('data-project' => $key);
	if ($wait_for_consent) {
		$a['data-cookieless'] = 'off';
	}
	return $a;
}

/**
 * WordPress's script tag for t.js, with our attributes added to that tag only: WordPress hands over the inline scripts
 * printed before it in the same string.
 */
function nextanalytica_with_attributes($script_html, $attrs) {
	$add = '';
	foreach ($attrs as $name => $value) {
		$add .= ' ' . preg_replace('/[^a-z0-9-]/', '', strtolower($name)) . '="' . htmlspecialchars((string) $value, ENT_QUOTES, 'UTF-8') . '"';
	}
	$ours = '/<script\b(?=[^>]*\bsrc=["\']' . preg_quote(NEXTANALYTICA_TAG_SRC, '/') . '["\'])/';
	return preg_replace($ours, '<script' . $add, $script_html, 1);
}

/** Until t.js has loaded, a stand-in keeps the page's calls in `__q`, in order; t.js takes them over (as the npm package's). */
function nextanalytica_stub_js() {
	return '(function(w){if(w.nextanalytica)return;var q=[],n={__q:q};'
		. '["consent","track","order","identify","group","setPersonProperties","reset"].forEach(function(m){n[m]=function(){q.push([m,[].slice.call(arguments)])}});'
		. 'w.nextanalytica=n;})(window);';
}

/**
 * The visitor's statistics answer from the WP Consent API, to the tag. A yes when a banner manages consent
 * (`wp_consent_type` is set) and `wp_has_consent` says so; a no only when the visitor said no (the category's cookie is
 * `deny`), since a no in "wait for consent" mode drops what the tag holds for a later yes; nothing while unanswered.
 * Read when the page is ready (the API's script may come after this one), when the banner sets its type, and on every
 * change.
 */
function nextanalytica_consent_js() {
	return '(function(w,d){function na(){return w.nextanalytica}'
		. 'function read(){if(typeof w.wp_has_consent!=="function"||!(w.wp_consent_type||w.wp_fallback_consent_type))return;'
		. 'var p=(w.consent_api&&w.consent_api.cookie_prefix)||"wp_consent",m=d.cookie.match(new RegExp("(?:^|; )"+p+"_statistics=([^;]*)"));'
		. 'if((m?m[1]:"")==="deny")na().consent(false);else if(w.wp_has_consent("statistics"))na().consent(true);}'
		. 'd.addEventListener("wp_listen_for_consent_change",function(e){var v=e.detail&&e.detail.statistics;'
		. 'if(v==="allow")na().consent(true);else if(v==="deny")na().consent(false);});'
		. 'd.addEventListener("wp_consent_type_defined",read);'
		. 'if(d.readyState==="loading")d.addEventListener("DOMContentLoaded",read);else read();'
		. '})(window,document);';
}

/** JSON that can't end a script or open markup, whatever the order holds. */
function nextanalytica_json($v) {
	return json_encode($v, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_UNICODE);
}

/**
 * A finished order as the tag's `order` call: its number, its total and its currency. With `$beacon` (a server key is
 * set), the page checks whether t.js arrived: 5 s on when its load failed, 15 s on otherwise. If the stand-in is still
 * there (an ad blocker stopped t.js), it tells the site, whose server then sends the order. `$beacon`: array('url' => …, 'order' => id, 'key' => order key).
 */
function nextanalytica_order_js($ref, $value, $currency, $beacon) {
	$o = array('ref' => substr((string) $ref, 0, 100), 'value' => round((float) $value, 2), 'currency' => strtoupper(substr((string) $currency, 0, 3)));
	$js = '(function(w){var n=w.nextanalytica=w.nextanalytica||{__q:[]};'
		. 'if(n.__q&&!n.order){n.order=function(){n.__q.push(["order",[].slice.call(arguments)])}}'
		. 'n.order(' . nextanalytica_json($o) . ');';
	if ($beacon) {
		// t.js failed to load (an ad blocker): tell the site after 5 s. Still loading on a slow network: wait until 15 s,
		// since a t.js that arrives after the site was told would send the order a second time.
		$js .= 'var failed=false;w.addEventListener("error",function(e){var s=e.target;if(s&&s.src&&s.src.indexOf(' . nextanalytica_json(NEXTANALYTICA_TAG_SRC) . ')===0)failed=true},true);'
			. 'function held(){return w.nextanalytica&&w.nextanalytica.__q}'
			. 'function tell(){if(!held()||!w.fetch)return;w.fetch(' . nextanalytica_json($beacon['url']) . ',{method:"POST",credentials:"omit",keepalive:true,'
			. 'headers:{"Content-Type":"application/json"},body:JSON.stringify(' . nextanalytica_json(array('order' => (int) $beacon['order'], 'key' => (string) $beacon['key'])) . ')})'
			. '.catch(function(){})}'
			. 'setTimeout(function(){if(failed)tell();else setTimeout(tell,10000)},5000);';
	}
	return $js . '})(window);';
}

/** One order as `POST /s` takes it: the site's own id for the buyer, the order number, its total and currency, when it was paid (ms). */
function nextanalytica_server_event($user_id, $ref, $value, $currency, $paid_at) {
	return array(
		'type' => 'order',
		'user_id' => substr((string) $user_id, 0, 200),
		'value' => round((float) $value, 2),
		'currency' => strtoupper(substr((string) $currency, 0, 3)),
		'ref' => substr((string) $ref, 0, 100),
		'ts' => (int) $paid_at * 1000,
	);
}

/** Where Connect sends the admin; '' when the settings address is too long for it (then the key is pasted instead). */
function nextanalytica_connect_url($site, $return, $state) {
	if (strlen($return) > NEXTANALYTICA_RETURN_MAX) {
		return '';
	}
	return NEXTANALYTICA_CONNECT_URL . '?' . http_build_query(array('site' => $site, 'return' => $return, 'state' => $state), '', '&', PHP_QUERY_RFC3986);
}

/** A one-time value that ties Connect's way back to the admin who started it: 32 random bytes, base64url. */
function nextanalytica_new_state() {
	return rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
}

/** A site address's host: lower case, no port, no leading www. */
function nextanalytica_host($url) {
	$h = strtolower((string) (function_exists('wp_parse_url')
		? wp_parse_url((string) $url, PHP_URL_HOST)
		: parse_url((string) $url, PHP_URL_HOST))); // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- outside WordPress, in the plain-PHP checks, only.
	return preg_replace('/^www\./', '', $h);
}

/**
 * Where this copy of the site runs, against the host it was connected on: 'same', 'subdomain' (a staging copy such as
 * staging.shop.example, whose visits the edge would count) or 'other'. Not connected yet counts as the same.
 */
function nextanalytica_host_state($connected, $current) {
	$connected = preg_replace('/^www\./', '', strtolower((string) $connected));
	$current = preg_replace('/^www\./', '', strtolower((string) $current));
	if ($connected === '' || $connected === $current) {
		return 'same';
	}
	$suffix = '.' . $connected;
	return substr($current, -strlen($suffix)) === $suffix ? 'subdomain' : 'other';
}

/**
 * A buyer's answer to "How did you hear about us?" as it is sent: without markup, on one line, up to 200 characters
 * (as the npm package's `heardFrom` cuts it). Not valid UTF-8, or nothing left: ''.
 */
function nextanalytica_heard_from_answer($v) {
	$v = trim((string) preg_replace('/\s+/u', ' ', wp_strip_all_tags((string) $v)));
	return preg_match('/^.{0,200}/su', $v, $m) === 1 ? trim($m[0]) : '';
}

/**
 * The answer as the tag's call `nextanalytica.track("heard_from", { answer })`, which waits in the stand-in's queue
 * until t.js has loaded, as the order's does. JSON that can't end the script (nextanalytica_json). No answer, no script.
 */
function nextanalytica_heard_from_js($answer) {
	$answer = nextanalytica_heard_from_answer($answer);
	if ($answer === '') {
		return '';
	}
	return '(function(w){var n=w.nextanalytica=w.nextanalytica||{__q:[]};'
		. 'if(n.__q&&!n.track){n.track=function(){n.__q.push(["track",[].slice.call(arguments)])}}'
		. 'n.track("heard_from",' . nextanalytica_json(array('answer' => $answer)) . ');})(window);';
}

/** The daily clean-up of answers whose order-received page never loaded: orders per batch, and batches per run at most. */
const NEXTANALYTICA_PURGE_BATCH = 100;
const NEXTANALYTICA_PURGE_BATCHES = 20;

/**
 * `wc_get_orders` arguments for one batch of orders placed more than 24 hours before `$now` that still have an answer.
 * `meta_key` with `meta_compare`, not `meta_query`: the posts order store drops `meta_query` (and would return every
 * order), while it passes `meta_key` and `meta_compare` on to WP_Query, and HPOS reads both forms.
 */
function nextanalytica_purge_query($now) {
	return array(
		'limit' => NEXTANALYTICA_PURGE_BATCH,
		'type' => 'shop_order',
		'date_created' => '<' . ((int) $now - 86400),
		'meta_key' => '_nextanalytica_heard_from', // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_meta_key
		'meta_compare' => 'EXISTS',
	);
}

/** Whether an order's stored answer is there to delete; an order without one is left alone and never saved. */
function nextanalytica_has_heard_from($meta) {
	return is_string($meta) && $meta !== '';
}

/** Whether to ask for another batch: the last was full and removed something, and the run has batches left. */
function nextanalytica_purge_again($fetched, $removed, $batch) {
	return $fetched >= NEXTANALYTICA_PURGE_BATCH && $removed > 0 && $batch + 1 < NEXTANALYTICA_PURGE_BATCHES;
}

/** What to do with the daily event on a page load: 'schedule' it with WooCommerce active, 'clear' it without, or ''. */
function nextanalytica_purge_schedule($woocommerce_active, $scheduled) {
	if ($woocommerce_active) {
		return $scheduled ? '' : 'schedule';
	}
	return $scheduled ? 'clear' : '';
}

/**
 * Whether a user agent is an AI crawler's or assistant's. The pattern is `AI_CRAWLER_UA` of packages/tag/src/crawlers.ts,
 * copied as it is (apps/edge/test/bots.test.ts checks the two agree): change them together.
 */
function nextanalytica_is_ai_crawler($ua) {
	return is_string($ua) && preg_match('/GPTBot|OAI-SearchBot|ChatGPT-User|ClaudeBot|Claude-SearchBot|Claude-User|PerplexityBot|Perplexity-User|Meta-ExternalAgent|Meta-WebIndexer|Meta-ExternalFetcher|Amazonbot|Amzn-SearchBot|Amzn-User|MistralAI-User|MistralAI-Index|MistralAI-Training|Bytespider|CCBot|DuckAssistBot/i', $ua) === 1;
}

/**
 * Cloudflare's own addresses, as it publishes them at https://www.cloudflare.com/ips-v4 and
 * https://www.cloudflare.com/ips-v6 (checked 2026-11-20). Refresh from those two pages.
 */
const NEXTANALYTICA_CLOUDFLARE_RANGES = array(
	'173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20',
	'188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
	'2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32',
);

/** An address as packed bytes (4 or 16), an IPv4-mapped IPv6 address as its 4; false when it isn't one. */
function nextanalytica_packed_ip($ip) {
	$b = is_string($ip) && $ip !== '' ? @inet_pton($ip) : false;
	if ($b !== false && strlen($b) === 16 && substr($b, 0, 12) === str_repeat("\0", 10) . "\xff\xff") {
		return substr($b, 12);
	}
	return $b;
}

/** Whether an address is inside a CIDR of its own family. */
function nextanalytica_ip_in($ip, $cidr) {
	list($net, $len) = explode('/', $cidr, 2);
	$a = nextanalytica_packed_ip($ip);
	$n = nextanalytica_packed_ip($net);
	$len = (int) $len;
	if ($a === false || $n === false || strlen($a) !== strlen($n)) {
		return false;
	}
	$bytes = intdiv($len, 8);
	$bits = $len % 8;
	if (substr($a, 0, $bytes) !== substr($n, 0, $bytes)) {
		return false;
	}
	if ($bits === 0) {
		return true;
	}
	$mask = (0xff << (8 - $bits)) & 0xff;
	return (ord($a[$bytes]) & $mask) === (ord($n[$bytes]) & $mask);
}

/**
 * The address to send for checking a bot: `$remote` (REMOTE_ADDR), unless the request came from one of Cloudflare's own
 * addresses, when the bot's is Cloudflare's `CF-Connecting-IP` (`$cf`). A request from Cloudflare without a usable header
 * gets no address (stored as unknown), never Cloudflare's own. A `CF-Connecting-IP` from anywhere else is ignored: anyone
 * can send that header.
 */
function nextanalytica_client_ip($remote, $cf) {
	$remote = is_string($remote) ? trim($remote) : '';
	if (nextanalytica_packed_ip($remote) === false) {
		return '';
	}
	foreach (NEXTANALYTICA_CLOUDFLARE_RANGES as $range) {
		if (nextanalytica_ip_in($remote, $range)) {
			$cf = is_string($cf) ? trim($cf) : '';
			return nextanalytica_packed_ip($cf) !== false ? $cf : '';
		}
	}
	return $remote;
}

/**
 * One crawler hit as the body of `POST /b`, as packages/tag/src/cloudflare.ts builds it, with sender "wordpress". The path
 * loses its query and fragment; the address is left out when there is none; fields are cut to the edge's limits so a
 * long one never gets the hit refused.
 */
function nextanalytica_crawl_payload($host, $path, $status, $ua, $ip, $ts_ms, $version) {
	$path = (string) preg_replace('/[?#].*$/s', '', (string) $path);
	$hit = array(
		'ts' => (int) $ts_ms,
		'host' => substr((string) $host, 0, 253),
		'path' => substr($path === '' ? '/' : $path, 0, 2048),
		'status' => max(0, min(599, (int) $status)),
		'ua' => substr((string) $ua, 0, 512),
	);
	if (is_string($ip) && $ip !== '') {
		$hit['ip'] = substr($ip, 0, 64);
	}
	return json_encode(array('sender' => 'wordpress', 'version' => (string) $version, 'hits' => array($hit)), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
}
