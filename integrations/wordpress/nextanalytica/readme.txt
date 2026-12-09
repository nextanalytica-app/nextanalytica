=== nextanalytica ===
Contributors: nextanalytica
Tags: analytics, woocommerce, privacy, cookieless, ai
Requires at least: 6.3
Tested up to: 7.1
Requires PHP: 7.4
Stable tag: 1.2.2
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

Cookieless web analytics your agent reads. Connect in a few clicks; WooCommerce orders count as purchases.

== Description ==

nextanalytica is headless web analytics: it counts your site's visits, and your agent (Claude, ChatGPT, Cursor and others connected over MCP) reads the numbers and answers your questions about them.

This plugin connects your WordPress site to nextanalytica:

* **Connect in a few clicks.** Click **Connect nextanalytica**, sign in, choose the project for your site (or make one) and you're back with the tag on every public page.
* **Cookieless until a visitor agrees.** Until then, the tag keeps nothing on the device and identifies nobody. Or tick **Count nothing until a visitor agrees**.
* **Your cookie banner works with no code.** With the WP Consent API (Complianz, CookieYes, Cookiebot and other banners use it), the visitor's statistics answer reaches nextanalytica.
* **WooCommerce orders as purchases.** A paid order counts once, with its number, total and currency, and keeps the channel the buyer came from.
* **Orders the browser can't send.** With an optional server key, orders paid later (bank transfer, cash on delivery) and orders an ad blocker kept from the tag are sent from your site's server.
* **How did you hear about us?** An optional field at the WooCommerce checkout, off until you turn it on. Your agent counts the buyers whose answer names an AI assistant.
* **AI crawlers.** With the server key, requests from AI crawlers and assistants (ChatGPT-User, ClaudeBot, PerplexityBot and others), which never run the tag, are sent from your server.
* **For agents too.** `wp nextanalytica set na_…` sets it up without a browser.

See [nextanalytica.app](https://nextanalytica.app).

== Installation ==

1. Install and activate the plugin.
2. Go to **Settings** > **nextanalytica** and click **Connect nextanalytica**.
3. Sign in to nextanalytica (this also creates your account), then choose your site's project, or make one.
4. You're back in WordPress, connected. Open your site once: nextanalytica sees the tag and the domain turns live within about a minute.

Prefer to paste? Under **Paste a project key instead**, paste the project key from nextanalytica (**Tracking**). From a terminal or an agent: `wp nextanalytica set na_…`.

For AI crawler hits, and WooCommerce orders paid later, paste a server key (nextanalytica, **Tracking** > **Keys**) under **Server key (optional)**, or run `wp nextanalytica server-key nask_…`.

To ask buyers how they heard about your store, tick **Ask at checkout** under **How did you hear about us?** (with WooCommerce).

== Frequently Asked Questions ==

= Do I need a cookie banner? =

Not for nextanalytica's own counting: until a visitor agrees, the tag counts without cookies and identifies nobody. Whether your site needs consent depends on where your visitors are and what else it does; you decide. With **Count nothing until a visitor agrees** on, nothing is sent before a yes.

= Which cookie banners work? =

Any banner that supports the WP Consent API, such as Complianz, CookieYes and Cookiebot's WordPress plugin. A yes to statistics lets the tag recognize returning visitors; a no removes what it kept. Without the API, call `window.nextanalytica.consent(true)` from your banner.

= How are WooCommerce orders counted? =

A paid order is sent once from the order-received page, with its number, total and currency. Reloading that page doesn't count it again. With a server key, an order paid later is sent from your server 30 minutes after it's paid, and an order whose page couldn't load the tag (an ad blocker) is sent within seconds. Orders created in the admin, by a point of sale or by subscription renewals aren't sent.

= What happens on a staging copy of my site? =

The plugin remembers the address it was connected on. On a copy at a subdomain of it (staging.example.com), the tag and orders pause, so the copy doesn't count as your site. On any other address, orders pause until you click **This is the live site**.

= Does it work with a page cache? =

Yes. The tag is the same on every page; the order-received page isn't cached by WooCommerce. AI crawler hits are the exception: see below.

= How does "How did you hear about us?" work? =

Turn it on under **Settings** > **nextanalytica** and the WooCommerce checkout gets an optional field with that question, after the order notes (on the classic checkout, not the Checkout block). The buyer's answer is sent once, with the tag, from the order-received page, then deleted from the order. While WooCommerce is active, a daily clean-up deletes any answer still on an order placed more than 24 hours ago (its order-received page never loaded), whether WooCommerce keeps orders in its own tables or as posts. Removing the plugin deletes any answer left. Your agent counts the people whose answer names an AI assistant, such as ChatGPT or Claude. It's off until you turn it on.

= How are AI crawlers counted? =

With a server key, the plugin sends each request from an AI crawler (ChatGPT-User, ClaudeBot, PerplexityBot and the others on nextanalytica's list) to nextanalytica after your page is served. Requests from people and other bots are never sent, so people never wait for it. Under PHP-FPM or LiteSpeed the plugin finishes the bot's response before sending; elsewhere the bot's own response can wait up to half a second. Like orders, it pauses on a copy of the site at another address.

Limits: a page served from a full-page cache (a caching plugin, your host's cache or a CDN) never reaches WordPress, so a crawler that gets it is not seen. For a cached site, use the Cloudflare Worker instead. The address sent for checking the bot is the one WordPress sees, or, when the request came from one of Cloudflare's own addresses, the bot's address from Cloudflare's CF-Connecting-IP header. Behind another proxy or load balancer, WordPress sees the proxy's address, and the hit is stored as unverified.

== External services ==

This plugin connects your site to nextanalytica, a web analytics service run by nextanalytica (https://nextanalytica.app). The service is the plugin's purpose: without it the plugin does nothing.

* **The tag.** Once connected, every public page loads `https://t.nextanalytica.app/t.js`, the service's script, which sends page views, clicks, forms (never what was typed), scroll, errors, page speed and the visitor's device and country to `t.nextanalytica.app`. IP addresses are used to find the country and, before consent, the day's visitor code, then dropped, never stored. Before a visitor agrees, nothing is kept on the device.
* **WooCommerce orders.** On the order-received page, the order's number, total and currency go to the tag. With a server key set, your server sends the same, with your customer's WooCommerce id (or the order number for a guest), to `https://t.nextanalytica.app/s`.
* **How did you hear about us?** Only when you turn it on: a buyer's answer goes to the tag from the order-received page, as an event.
* **AI crawlers.** With a server key set, each request from an AI crawler (its user agent, the page's address and status, the time, and the crawler's IP address, used to check the bot is who it says, then dropped, never stored) goes from your server to `https://t.nextanalytica.app/b`. Requests from people are never sent.
* **Connect.** Only when an admin clicks **Connect nextanalytica**: the browser opens `https://nextanalytica.app/connect` with your site's address and the settings page's address, and comes back with the project key.

The plugin sends nothing when it's activated, and nothing about you or your admins.

Terms of service: https://nextanalytica.app/terms
Privacy policy: https://nextanalytica.app/privacy

== Screenshots ==

1. Connect your site in one click.
2. Choose the project for your site in nextanalytica.
3. Connected: the tag is on every public page.

== Changelog ==

= 1.2.2 =
* Five more AI crawlers sent: Meta-WebIndexer, Amzn-SearchBot, Amzn-User, MistralAI-Index and MistralAI-Training.

= 1.2.1 =
* The description no longer names a history length.

= 1.2.0 =
* AI crawler hits sent to nextanalytica from your server, with the server key.
* An optional "How did you hear about us?" field at the WooCommerce checkout, off until you turn it on.

= 1.1.0 =
* Connect nextanalytica: sign in and choose a project instead of pasting a key.
* Cookie banners through the WP Consent API.
* "Count nothing until a visitor agrees".
* WooCommerce: orders paid later and orders an ad blocker stopped, from your server, with a server key.
* A pause on staging copies of the site.
* `wp nextanalytica` commands.
* The tag is enqueued the WordPress way, with async loading.

= 1.0.0 =
* The tag in the head; WooCommerce orders as purchases.
