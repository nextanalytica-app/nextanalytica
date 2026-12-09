import { defineConfig } from "vitest/config";
import { unit } from "../../vitest.shared.ts";

// react-native and the optional modules are hand-written mocks (test/stubs), linked as devDependencies.
export default defineConfig({ test: unit });
