/**
 * Locally the web app runs on Vite and sends /api to the App API (`pnpm --filter @nextanalytica/api dev`), so the
 * session cookie and the Origin check see one host, as in production where both live on dash.nextanalytica.app.
 * Start the API with PUBLIC_URL=http://localhost:5173 so sign-in links land here.
 */
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { sitePages } from "./site.plugin.ts";
import { unit } from "../../vitest.shared.ts";

export default defineConfig({
  plugins: [react(), sitePages()],
  server: { port: 5173, strictPort: true, proxy: { "/api": { target: "http://127.0.0.1:8790", xfwd: true } } },
  preview: { port: 5173, proxy: { "/api": { target: "http://127.0.0.1:8790", xfwd: true } } },
  test: unit, // the shared per-test limit: 30 s on CI, where a cold render of every docs page took over 5
});
