/** Types for ee.mjs. */
export type Pin = { sri: string; name: string };
/** What build.mjs hands the step: esbuild with the shared mangle cache, and the pin of a file under dist/. */
export type BuildKit = { make(o: Record<string, unknown>): Promise<void>; pin(file: string): Pin };
/** The step's answer: the hashes t.js carries (by key in SRI) and the lazy files of the manifest. */
export type BuildStep = (kit: BuildKit) => Promise<{ sri: Record<string, string>; lazy: Record<string, Pin> }>;
export function eeBuild(o?: { root?: URL; env?: Record<string, string | undefined> }): Promise<BuildStep | null>;
