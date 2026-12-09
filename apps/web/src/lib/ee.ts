/**
 * The web app's door to ee/ (the company features, under their own license) for Your projects, the Connect screen and
 * pages of ee/'s own: an existing Studio, the Connect screen's modes and the Shopify app's page come from
 * ee/src/web/index.ts when that folder is in the tree, and are simply absent when it isn't. A glob, not an import, so
 * the app builds either way. The Site window's Plan section has its own door (ee-site.ts), so it stays in that window's
 * chunk.
 */
import type { ComponentType } from "react";
import type { ConnectMode } from "./connect.ts";

export interface WebEe {
  Studio?: ComponentType;
  /** Modes of the Connect screen (lib/connect.ts). */
  connect?: ConnectMode[];
  /** Pages of ee/'s own, each at its path, outside our sign-in (inside Shopify admin: Shopify's session token, whose frame can't carry our cookie). */
  pages?: { path: string; Page: ComponentType<{ search: string }> }[];
}

const found = Object.values(import.meta.glob<WebEe>("../../../../ee/src/web/index.ts", { eager: true, import: "default" }));
export const ee: WebEe = found[0] ?? {};
