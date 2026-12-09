<?php
/** Plain-PHP checks of the plugin's core: `php integrations/wordpress/tests/core-test.php` prints "ok N checks" or fails. */
define('ABSPATH', __DIR__ . '/');
require __DIR__ . '/../nextanalytica/includes/core.php';
// WordPress's own, as wp-includes/formatting.php has it
function wp_strip_all_tags($text, $remove_breaks = false) {
	$text = preg_replace('@<(script|style)[^>]*?>.*?</\\1>@si', '', (string) $text);
	$text = strip_tags($text);
	if ($remove_breaks) {
		$text = preg_replace('/[\r\n\t ]+/', ' ', $text);
	}
	return trim($text);
}

$checks = 0;
function check($ok, $what) {
	global $checks;
	$checks++;
	if (!$ok) {
		fwrite(STDERR, "failed: $what\n");
		exit(1);
	}
}
function has($haystack, $needle) {
	return strpos($haystack, $needle) !== false;
}

$key = 'na_SDTrxafpzeO58tk2';

// keys
check(nextanalytica_valid_key($key), 'a project key');
check(!nextanalytica_valid_key('na_short'), 'too short');
check(!nextanalytica_valid_key('ga_abcdefghijklmnop'), 'not ours');
check(!nextanalytica_valid_key('na_abcdefgh"><script>'), 'no markup in a key');
check(!nextanalytica_valid_key(null), 'no key');
check(nextanalytica_valid_server_key('nask_' . str_repeat('a', 24)), 'a server key');
check(!nextanalytica_valid_server_key('nask_short'), 'a short server key');
check(!nextanalytica_valid_server_key($key), 'a project key is no server key');

// the tag's attributes, exactly get_tag's
check(nextanalytica_tag_attributes($key, false) === array('data-project' => $key), 'the attributes');
check(nextanalytica_tag_attributes($key, true) === array('data-project' => $key, 'data-cookieless' => 'off'), 'waiting for consent');
$wp = '<script src="https://t.nextanalytica.app/t.js" id="nextanalytica-js" async data-wp-strategy="async"></script>' . "\n";
$out = nextanalytica_with_attributes($wp, nextanalytica_tag_attributes($key, false));
check(has($out, ' data-project="' . $key . '"'), 'the key on the line');
check(!has($out, 'data-cookieless'), 'counting without consent by default');
check(substr_count($out, '<script') === 1 && has($out, 'src="https://t.nextanalytica.app/t.js"'), 'one script, our src');
check(has(nextanalytica_with_attributes($wp, nextanalytica_tag_attributes($key, true)), ' data-cookieless="off"'), 'waiting on the line');
$withBefore = '<script id="nextanalytica-js-before">window.x=1;</script>' . "\n" . $wp;
$out2 = nextanalytica_with_attributes($withBefore, nextanalytica_tag_attributes($key, false));
check(has($out2, '<script id="nextanalytica-js-before">'), 'the inline script before t.js is left alone');
check(preg_match('/<script data-project="' . $key . '" src="https:\/\/t\.nextanalytica\.app\/t\.js"/', $out2) === 1, 'the key goes on t.js itself');
check(has(nextanalytica_with_attributes($wp, array('data-x' => '"><b>')), 'data-x="&quot;&gt;&lt;b&gt;"'), 'attributes are escaped');

// the stand-in keeps calls until t.js arrives
$stub = nextanalytica_stub_js();
check(has($stub, '__q') && has($stub, '"consent"') && has($stub, '"order"'), 'the stand-in keeps consent and order');

// consent from the WP Consent API: yes on allow, no only on an explicit deny, nothing unanswered
$c = nextanalytica_consent_js();
check(has($c, 'wp_listen_for_consent_change'), 'listens for changes');
check(has($c, 'wp_has_consent("statistics")'), 'reads the statistics answer');
check(substr_count($c, 'consent(false)') === 2, 'two places say no');
check(preg_match_all('/"deny"\)[^;]*consent\(false\)/', $c) === 2, 'each no follows a deny');
check(has($c, 'wp_consent_type'), 'only when a banner manages consent');

// an order as the tag's call
$s = nextanalytica_order_js('1001', '49.9', 'eur', null);
check(has($s, 'n.order({"ref":"1001","value":49.9,"currency":"EUR"})'), 'the order call');
check(!has($s, 'fetch('), 'no beacon without a server key');
$evil = nextanalytica_order_js('</script><script>alert(1)</script>', 1, 'usd', null);
check(!has($evil, '</script>'), 'an order number can\'t end the script');
$b = nextanalytica_order_js('1001', 10, 'EUR', array('url' => 'https://shop.example/wp-json/nextanalytica/v1/undelivered', 'order' => 77, 'key' => 'wc_order_abc'));
check(has($b, 'https:\/\/shop.example\/wp-json\/nextanalytica\/v1\/undelivered'), 'the beacon address');
check(has($b, '"order":77') && has($b, '"key":"wc_order_abc"'), 'the beacon body');
check(has($b, '5000') && has($b, '__q'), 'the beacon checks the tag after 5 s');
check(has($b, 'addEventListener("error"') && has($b, 'setTimeout(tell,10000)'), 'a slow tag gets 15 s unless its load failed');

// a server event, as POST /s takes it
check(nextanalytica_server_event('wc_order_1001', '1001', '49.9', 'eur', 1763600000) === array('type' => 'order', 'user_id' => 'wc_order_1001', 'value' => 49.9, 'currency' => 'EUR', 'ref' => '1001', 'ts' => 1763600000000), 'the server event');

// Connect
$ret = 'https://shop.example/wp-admin/options-general.php?page=nextanalytica';
$u = nextanalytica_connect_url('https://shop.example/', $ret, 'abc');
check(strpos($u, 'https://nextanalytica.app/connect?') === 0, 'the connect address');
parse_str(parse_url($u, PHP_URL_QUERY), $q);
check($q === array('site' => 'https://shop.example/', 'return' => $ret, 'state' => 'abc'), 'its query round-trips');
check(nextanalytica_connect_url('https://shop.example/', 'https://shop.example/' . str_repeat('a', 280), 'abc') === '', 'a return over 300 characters');
$st = nextanalytica_new_state();
check(preg_match('/^[A-Za-z0-9_-]{43}$/', $st) === 1, 'a state of 43 characters');
check($st !== nextanalytica_new_state(), 'a new state each time');

// the site's host, and a copy of the site
check(nextanalytica_host('https://WWW.Shop.example:8443/blog') === 'shop.example', 'the host');
check(nextanalytica_host_state('shop.example', 'www.shop.example') === 'same', 'www is the same site');
check(nextanalytica_host_state('shop.example', 'staging.shop.example') === 'subdomain', 'a staging subdomain');
check(nextanalytica_host_state('shop.example', 'shop.kinsta.cloud') === 'other', 'another host');
check(nextanalytica_host_state('shop.example', 'myshop.example') === 'other', 'a suffix is not a subdomain');
check(nextanalytica_host_state('', 'shop.example') === 'same', 'not connected yet: nothing to compare');

// server keys, as the crawler sender checks them
check(nextanalytica_valid_server_key('nask_' . str_repeat('A1_-', 16)), 'a 64 character key body');
check(!nextanalytica_valid_server_key('nask_' . str_repeat('a', 65)), 'a server key too long');
check(!nextanalytica_valid_server_key('nask_' . str_repeat('a', 24) . "\n"), 'no trailing newline in a key');
check(!nextanalytica_valid_server_key(null), 'no server key');

// AI crawlers
check(nextanalytica_is_ai_crawler('Mozilla/5.0 AppleWebKit/537.36; compatible; ChatGPT-User/1.0; +https://openai.com/bot'), 'ChatGPT-User');
check(nextanalytica_is_ai_crawler('mozilla/5.0 (compatible; gptbot/1.2)'), 'case-insensitive');
check(!nextanalytica_is_ai_crawler('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'), 'Chrome');
check(!nextanalytica_is_ai_crawler('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'), 'Googlebot is not on the list');
check(!nextanalytica_is_ai_crawler(''), 'no user agent');
check(!nextanalytica_is_ai_crawler(null), 'no user agent at all');

$p = json_decode(nextanalytica_crawl_payload('example.com', '/pricing?a=1#x', 200, 'ChatGPT-User/1.0', '203.0.113.7', 1700000000000, '1.2.0'), true);
check($p['sender'] === 'wordpress' && $p['version'] === '1.2.0', 'the sender and its version');
check(count($p['hits']) === 1, 'one hit');
$h = $p['hits'][0];
check($h['path'] === '/pricing', 'the query is cut');
check($h['host'] === 'example.com' && $h['status'] === 200 && $h['ua'] === 'ChatGPT-User/1.0' && $h['ip'] === '203.0.113.7', 'the hit\'s fields');
check($h['ts'] === 1700000000000, 'ts in milliseconds');
$p = json_decode(nextanalytica_crawl_payload('example.com', '?a=1', 0, 'GPTBot', '', 1700000000000, '1.2.0'), true);
check($p['hits'][0]['path'] === '/' && !array_key_exists('ip', $p['hits'][0]) && $p['hits'][0]['status'] === 0, 'an empty path is /, no ip is left out, an unknown status is 0');
check(NEXTANALYTICA_CRAWL_URL === 'https://t.nextanalytica.app/b', 'hits go to /b');

// the address sent: Cloudflare's header only when the request really came from Cloudflare
check(nextanalytica_client_ip('203.0.113.7', '') === '203.0.113.7', 'no Cloudflare: the address WordPress sees');
check(nextanalytica_client_ip('203.0.113.7', '20.171.206.7') === '203.0.113.7', 'a CF-Connecting-IP from outside Cloudflare is anyone\'s: ignored');
check(nextanalytica_client_ip('173.245.48.9', '20.171.206.7') === '20.171.206.7', 'from Cloudflare (IPv4): the bot\'s address from its header');
check(nextanalytica_client_ip('104.27.255.255', '20.171.206.7') === '20.171.206.7', 'the last address of 104.24.0.0/14');
check(nextanalytica_client_ip('104.28.0.0', '20.171.206.7') === '104.28.0.0', 'one past 104.24.0.0/14 is not Cloudflare');
check(nextanalytica_client_ip('2606:4700:10::6814:1', '2a02:6b8::1') === '2a02:6b8::1', 'from Cloudflare (IPv6)');
check(nextanalytica_client_ip('2a06:98c7:ffff::1', '20.171.206.7') === '20.171.206.7', 'inside a /29');
check(nextanalytica_client_ip('2a06:98d0::1', '20.171.206.7') === '2a06:98d0::1', 'past the /29');
check(nextanalytica_client_ip('::ffff:173.245.48.9', '20.171.206.7') === '20.171.206.7', 'an IPv4-mapped Cloudflare address');
check(nextanalytica_client_ip('173.245.48.9', '') === '', 'from Cloudflare without its header: no address, never Cloudflare\'s');
check(nextanalytica_client_ip('173.245.48.9', 'not-an-ip') === '', 'from Cloudflare with a broken header: no address');
check(nextanalytica_client_ip('', '20.171.206.7') === '', 'no address at all');
check(count(NEXTANALYTICA_CLOUDFLARE_RANGES) === 22, 'Cloudflare\'s 15 IPv4 and 7 IPv6 ranges');

// "How did you hear about us?"
check(nextanalytica_heard_from_answer("  <b>Chat\nGPT</b>  told me ") === 'Chat GPT told me', 'an answer without markup, on one line');
check(preg_match_all('/./su', nextanalytica_heard_from_answer(str_repeat('é', 250))) === 200, 'an answer is cut at 200 characters, not bytes');
check(nextanalytica_heard_from_answer("\xff\xfe") === '', 'not UTF-8: nothing');
check(nextanalytica_heard_from_answer('<script>alert(1)</script>Perplexity') === 'Perplexity', 'a script in an answer goes with its content');
$s = nextanalytica_heard_from_js('ChatGPT');
check(has($s, 'n.track("heard_from",{"answer":"ChatGPT"})'), 'the heard_from call');
check(has($s, 'n.__q.push(["track"'), 'it waits for the tag');
check(nextanalytica_heard_from_js('  ') === '', 'no answer, no script');
$evil = nextanalytica_heard_from_js('"</script><script>alert(1)</script>');
check(!has($evil, '</script>') && !has($evil, '<script>alert'), 'an answer can\'t end the script');

// the daily clean-up of answers whose order-received page never loaded
$q = nextanalytica_purge_query(1700086400);
check($q['meta_key'] === '_nextanalytica_heard_from' && $q['meta_compare'] === 'EXISTS', 'only orders with an answer: meta_key and meta_compare, which the posts store and HPOS both honour');
check(!array_key_exists('meta_query', $q), 'no meta_query: the posts store drops it and would return every order');
check($q['date_created'] === '<1700000000', 'orders placed more than 24 hours ago');
check($q['limit'] === NEXTANALYTICA_PURGE_BATCH && $q['type'] === 'shop_order', 'one batch of orders');
check(nextanalytica_has_heard_from('ChatGPT'), 'an answer to delete');
check(!nextanalytica_has_heard_from('') && !nextanalytica_has_heard_from(null) && !nextanalytica_has_heard_from(array()), 'nothing to delete: the order is left alone, never saved');
check(nextanalytica_purge_again(NEXTANALYTICA_PURGE_BATCH, NEXTANALYTICA_PURGE_BATCH, 0), 'a full batch, all removed: another');
check(!nextanalytica_purge_again(NEXTANALYTICA_PURGE_BATCH - 1, NEXTANALYTICA_PURGE_BATCH - 1, 0), 'a short batch: the last');
check(!nextanalytica_purge_again(NEXTANALYTICA_PURGE_BATCH, 0, 0), 'a batch that removed nothing: stop, it would only return the same orders');
check(!nextanalytica_purge_again(NEXTANALYTICA_PURGE_BATCH, NEXTANALYTICA_PURGE_BATCH, NEXTANALYTICA_PURGE_BATCHES - 1), 'at most so many batches a day');
check(nextanalytica_purge_schedule(true, false) === 'schedule', 'WooCommerce active, not scheduled: schedule');
check(nextanalytica_purge_schedule(true, true) === '', 'already scheduled: nothing');
check(nextanalytica_purge_schedule(false, false) === '', 'no WooCommerce: never scheduled');
check(nextanalytica_purge_schedule(false, true) === 'clear', 'WooCommerce gone: the schedule is cleared');

echo "ok $checks checks\n";
