// Builds what npm ships, the folder dist/ (package.json `publishConfig.directory`, so `pnpm pack` and `pnpm publish`
// take it as the package):
// - index.js (CommonJS: Metro reads it, by the "react-native" condition) and index.mjs (ESM), each with the tracker core
//   bundled in (packages/tracker/src: no public package of its own). React, React Native and every optional peer stay
//   outside, and the require of an optional module stays a plain require in a try, so Metro bundles that module when
//   the app has it and leaves it out when not;
// - types/: only the declarations index.d.ts reaches, none of which may name the private tracker package;
// - package.json without the workspace's devDependencies and scripts, and README.md.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const external = [
  "react", "react/jsx-runtime", "react-native",
  "@react-native-async-storage/async-storage", "expo-application", "expo-constants", "expo-device", "expo-updates", "expo-router", "@react-navigation/native",
];
rmSync("dist", { recursive: true, force: true });
const common = { entryPoints: ["src/index.ts"], bundle: true, platform: "neutral", target: "es2020", jsx: "automatic", external, metafile: true, logLevel: "warning" };
for (const [format, outfile] of [["cjs", "dist/index.js"], ["esm", "dist/index.mjs"]]) {
  const { metafile } = await build({ ...common, format, outfile });
  // Only our code goes in: the SDK and the tracker core, never a module of React Native's or an app's.
  const outside = Object.keys(metafile.inputs).filter((f) => !/^(src|\.\.\/tracker\/src)\//.test(f));
  if (outside.length) throw new Error(`${outfile} bundles code from outside the SDK and the tracker core: ${outside.join(", ")}`);
}

execFileSync(process.execPath, [new URL("./node_modules/typescript/bin/tsc", import.meta.url).pathname, "-p", "tsconfig.build.json"], { stdio: "inherit" });
// The declarations a user's TypeScript loads, from index.d.ts on; the rest (the internals) go.
const reached = new Set(), next = ["index"];
while (next.length) {
  const f = next.pop();
  if (reached.has(f)) continue;
  reached.add(f);
  const d = readFileSync(`dist/types/${f}.d.ts`, "utf8");
  if (d.includes("@nextanalytica/")) throw new Error(`dist/types/${f}.d.ts names a private package`);
  for (const [, m] of d.matchAll(/(?:from |import\()"\.\/([\w-]+)(?:\.js)?"/g)) if (existsSync(`dist/types/${m}.d.ts`)) next.push(m);
}
for (const f of readdirSync("dist/types")) if (!reached.has(f.replace(/\.d\.ts$/, ""))) rmSync(`dist/types/${f}`);

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const at = (p) => p.replace(/^\.\/dist\//, "./");
const exportsOf = (e) => (typeof e === "string" ? at(e) : Object.fromEntries(Object.entries(e).map(([k, v]) => [k, exportsOf(v)])));
const keep = ["name", "version", "description", "license", "sideEffects", "homepage", "keywords", "peerDependencies", "peerDependenciesMeta"];
writeFileSync("dist/package.json", `${JSON.stringify({
  ...Object.fromEntries(keep.filter((k) => k in pkg).map((k) => [k, pkg[k]])),
  main: at(pkg.main), module: at(pkg.module), "react-native": at(pkg["react-native"]), types: at(pkg.types), exports: exportsOf(pkg.exports),
}, null, 2)}\n`);
copyFileSync("README.md", "dist/README.md");
