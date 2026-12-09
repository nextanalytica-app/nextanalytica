// What the edge serves, shared by the build, the release, the deploy guard and the Worker. No `node:` imports: the
// Worker bundles this file.
export const FILES = ["t.js", "x.js", "v.js", "s.js"];
export const ALIAS_CACHE = "public, max-age=300";
export const IMMUTABLE_CACHE = "public, max-age=31536000, immutable";
/** The pre-compressed copies in `z/`, by the `Content-Encoding` they answer. */
export const ENCODINGS = { br: ".br", gzip: ".gz" };
/** Where a path's copy lives: `/t.js` gives `/z/t.js.br`, `/a/X.js` gives `/z/a/X.js.gz`. */
export const zPathOf = (path, enc) => `/z${path}${ENCODINGS[enc]}`;
