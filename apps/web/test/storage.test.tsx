/** The project screen's storage line (screens/Storage.tsx): the cloud offers a longer history, a self-host has no paid option. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Storage } from "../src/screens/Storage.tsx";
import { showsKeep } from "../src/lib/windows.ts";

const pulse = { visitorsNow: 1, visitsToday: 2, eventsStored: 1234, keepDays: 400 };
const html = (selfHosted: boolean) => renderToStaticMarkup(<Storage pulse={pulse} selfHosted={selfHosted} onUpgrade={() => {}} />);

describe("Storage on the cloud", () => {
  it("is unchanged: Last 13 months, the paid tooltip and the Upgrade button", () => {
    const h = html(false);
    expect(h).toContain("Last 13 months");
    expect(h).toContain("We keep the last 13 months of events for free. Want a longer history? Keeping more will be a paid option.");
    expect(h).toMatch(/<button[^>]*class="tip-up"[^>]*>Upgrade/);
    expect(h).toContain("1,234</b> events stored");
  });
});

describe("Storage on a self-host", () => {
  it("shows Storage, Last N and the events count", () => {
    const h = html(true);
    expect(h).toContain("<span>Storage</span>");
    expect(h).toContain("Last 13 months");
    expect(h).toContain("1,234</b> events stored");
  });
  it("has no Upgrade button and no paid wording", () => {
    const h = html(true);
    expect(h).not.toContain("Upgrade");
    expect(h).not.toContain("tip-up");
    expect(h.toLowerCase()).not.toContain("paid");
    expect(h.toLowerCase()).not.toContain("for free");
  });
  it("tells what this server keeps, in one sentence", () =>
    expect(html(true)).toContain("This server keeps the last 13 months of events."));
});

describe("the keep window", () => {
  it("opens on the cloud only", () => {
    expect(showsKeep("keep", false)).toBe(true);
    expect(showsKeep("keep", true)).toBe(false);
    expect(showsKeep("site", false)).toBe(false);
    expect(showsKeep(undefined, false)).toBe(false);
  });
});
