/**
 * Our own tag's events (lib/track.ts): queued until the tag loads, sent straight once it has, and a new account's
 * welcome mark counted once and dropped from the address.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { countSignup, track } from "../src/lib/track.ts";

const w = globalThis as unknown as { window: { nextanalytica?: { track?: (n: string) => void; __q?: [string, unknown[]][] } } };

describe("our own tag's events", () => {
  afterEach(() => { delete (w as { window?: unknown }).window; });

  it("wait in the queue the tag reads on start, and go straight to it once it has loaded", () => {
    w.window = {};
    track("signup");
    track("project_added");
    expect(w.window.nextanalytica?.__q).toEqual([["track", ["signup"]], ["track", ["project_added"]]]);
    const sent = vi.fn();
    w.window.nextanalytica = { track: sent };
    track("signup");
    expect(sent).toHaveBeenCalledWith("signup");
  });

  it("a welcome mark counts one sign-up and leaves the rest of the address as it was", () => {
    w.window = {};
    const h = { state: { k: 1 }, replaceState: vi.fn() };
    expect(countSignup({ href: "https://dash.nextanalytica.app/projects?w=tracking&welcome=1#top" }, h)).toBe(true);
    expect(h.replaceState).toHaveBeenCalledWith({ k: 1 }, "", "/projects?w=tracking#top");
    expect(w.window.nextanalytica?.__q).toEqual([["track", ["signup"]]]);
  });

  it("no mark, no sign-up", () => {
    w.window = {};
    const h = { state: null, replaceState: vi.fn() };
    expect(countSignup({ href: "https://dash.nextanalytica.app/" }, h)).toBe(false);
    expect(h.replaceState).not.toHaveBeenCalled();
    expect(w.window.nextanalytica).toBeUndefined();
  });
});
