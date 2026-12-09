import { useEffect } from "react";
import { screen } from "./sdk";

type Route = { name?: string };
type Navigation = {
  isReady?(): boolean;
  getCurrentRoute?(): Route | undefined;
  addListener?(event: string, fn: () => void): (() => void) | void;
};
/**
 * A React Navigation container ref from `useNavigationContainerRef()` or `createNavigationContainerRef()`: it can be
 * listened to before the container mounts. (A `useRef` ref works only when the container is mounted by the time the
 * hook's effect runs, as it is when both are in the same component.)
 */
export type NavigationRef = ({ current?: Navigation | null } & Navigation) | null | undefined;

/**
 * React Navigation: every screen the container shows is a screen view, `/<route name>` with the name as its title.
 * Pass the ref you give `<NavigationContainer ref={…}>`. Until the container is ready the hook waits for its `ready`.
 */
export function useNextanalyticsNavigation(ref: NavigationRef): void {
  useEffect(() => {
    try {
      // createNavigationContainerRef() answers itself (its `current` is null until mounted); useRef holds the container.
      const nav = typeof ref?.addListener === "function" ? ref : ref?.current;
      if (!nav) return undefined;
      const seen = () => {
        try {
          if (nav.isReady?.() === false) return; // its `ready` comes later, and with it the first screen
          const r = nav.getCurrentRoute?.();
          if (r?.name) screen(r.name, `/${r.name}`);
        } catch { /* not ready */ }
      };
      seen();
      const off = ["ready", "state"].map((e) => nav.addListener?.(e, seen));
      return () => { for (const f of off) try { if (typeof f === "function") f(); } catch { /* ours */ } };
    } catch {
      return undefined;
    }
  }, [ref]);
}

let router: { usePathname?: () => string } | undefined | null = null;
/** expo-router, when the app has it (an optional peer). */
const expoRouter = () => {
  if (router === null) try { router = require("expo-router"); } catch { router = undefined; }
  return router;
};

/** Expo Router: every path the app shows (`usePathname()`) is a screen view, the path as its route and its title. */
export function useNextanalyticsExpoRouter(): void {
  let path: string | undefined;
  try { path = expoRouter()?.usePathname?.(); } catch { path = undefined; }
  useEffect(() => { if (path) screen(path, path); }, [path]);
}
