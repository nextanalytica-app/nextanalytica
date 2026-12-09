// An optional module's hand-written mock: whatever the test put in globalThis.__na[name], read on every access, since
// Node keeps a required module for the whole run. A module the test left out reads as one with nothing in it.
module.exports = (name) => new Proxy({}, { get: (_, k) => globalThis.__na?.[name]?.[k] });
