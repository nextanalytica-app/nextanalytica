/**
 * The user agents of AI crawlers and assistants, as one regex every sender ships (the Cloudflare Worker, the WordPress
 * plugin, the Next.js middleware): a request whose user agent matches is sent to the edge, any other never is. The edge's
 * `AI_BOTS` (apps/edge/src/bots.ts) names the same bots with their owner and purpose, and its test checks the two agree.
 *
 * Only syntax that JavaScript and PHP's PCRE share: plain alternation of names and the case-insensitive flag, so
 * `.source` can be copied into PHP as it is.
 */
export const AI_CRAWLER_UA: RegExp = /GPTBot|OAI-SearchBot|ChatGPT-User|ClaudeBot|Claude-SearchBot|Claude-User|PerplexityBot|Perplexity-User|Meta-ExternalAgent|Meta-WebIndexer|Meta-ExternalFetcher|Amazonbot|Amzn-SearchBot|Amzn-User|MistralAI-User|MistralAI-Index|MistralAI-Training|Bytespider|CCBot|DuckAssistBot/i;
