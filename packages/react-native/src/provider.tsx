import { useState, type ReactNode } from "react";
import { init, type InitOptions } from "./sdk";

export type NextanalyticsProviderProps = InitOptions & { projectKey: string; children?: ReactNode };

/** At the app's root: starts the SDK once, as the app first renders (before its screens' effects run). */
export function NextanalyticsProvider({ projectKey, children, ...options }: NextanalyticsProviderProps) {
  useState(() => init(projectKey, options));
  return <>{children}</>;
}
