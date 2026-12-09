// The internal property names esbuild shortens in the served files (build.mjs `mangleProps`), one name for the same
// property in t.js, x.js and v.js (one `mangleCache`).
// An allowlist, never a pattern: a property that is also a config key, a wire key, a `dataset` read, a LineAttrs key, a
// public Api method, a name on the page's own objects (dataLayer, fbq) or a DOM and Web API member (`vitals`, `flush`, `request`,
// `store`, `path`, `send`, `title`, `host`, `status`, `language`) must keep its name, or the tag breaks silently.
// Each is at least 4 characters long (a shorter one saves nothing and may be a wire or config key). The test in
// test/tracker.test.ts holds this list against those sets.
export const MANGLE = ["pageview", "queued", "vital", "clickId", "clickValue", "leave", "hold"];
