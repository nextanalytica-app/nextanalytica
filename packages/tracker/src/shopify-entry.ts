import { startShopifyPage } from "./shopify";

/** dist/s.js: the Shopify storefront's part (shopify.ts), on its own script line. Anything that goes wrong stays here. */
if (typeof window != "undefined") try { startShopifyPage(window as never); } catch { /* the page and t.js go on */ }
