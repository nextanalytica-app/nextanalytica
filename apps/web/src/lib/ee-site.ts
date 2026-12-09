/**
 * The web app's door to ee/ for the Site window: the Plan section and the survey line come from ee/src/web/site.ts when that folder is in
 * the tree, and is simply absent when it isn't. Only Site.tsx imports this, so the section loads with that window's
 * chunk, not with the first page.
 */
import type { ComponentType } from "react";
import type { Project } from "./api.ts";

export interface WebEeSite {
  Plan?: ComponentType<{ p: Project }>;
  Survey?: ComponentType<{ p: Project; can: boolean }>;
}

const found = Object.values(import.meta.glob<WebEeSite>("../../../../ee/src/web/site.ts", { eager: true, import: "default" }));
export const eeSite: WebEeSite = found[0] ?? {};
