/**
 * The Agent window's door to ee/: the Allow schedules page and the runner's hook come from ee/src/web/agent.ts when that
 * folder is in the tree, and are simply absent when it isn't. A glob, not an import, so the app builds either way.
 */
import type { ComponentType } from "react";
import type { Project, RunnerState } from "./api.ts";

/** The web app's door to ee/ for the Agent window: read only by that window's files, so it loads with its chunk. */
export interface WebEeAgent {
  /** The Allow schedules page (`agent/schedules`). */
  Schedules?: ComponentType<{ p: Project; go: (w?: string) => void }>;
  /** Whether this member's own Claude runs their schedules, and their setup; undefined while it loads. */
  useRunner?: (projectId: string) => RunnerState | undefined;
}

const found = Object.values(import.meta.glob<WebEeAgent>("../../../../ee/src/web/agent.ts", { eager: true, import: "default" }));
export const eeAgent: WebEeAgent = found[0] ?? {};
