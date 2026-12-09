/** The web app's doors to ee/ (lib/ee.ts, lib/ee-site.ts, lib/ee-agent.ts): Studio, the Connect screen's modes, ee/'s own pages, the Plan section and the Allow schedules page show only when their entry is in the tree. */
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ee } from "../src/lib/ee.ts";
import { eeSite } from "../src/lib/ee-site.ts";
import { eeAgent } from "../src/lib/ee-agent.ts";

describe("ee", () => {
  it("Studio comes from ee/ exactly when its entry is there", () => {
    expect(!!ee.Studio).toBe(existsSync(new URL("../../../ee/src/web/index.ts", import.meta.url)));
  });
  it("the Connect screen's modes come from ee/ exactly when its entry is there", () => {
    expect(!!ee.connect?.length).toBe(existsSync(new URL("../../../ee/src/web/index.ts", import.meta.url)));
  });
  it("ee/'s own pages come from ee/ exactly when its entry is there", () => {
    const hasEe = existsSync(new URL("../../../ee/src/web/index.ts", import.meta.url));
    expect((ee.pages ?? []).map(p => p.path)).toEqual(hasEe ? ["/shopify"] : []);
  });
  it("the Plan section comes from ee/ exactly when its entry is there", () => {
    expect(!!eeSite.Plan).toBe(existsSync(new URL("../../../ee/src/web/site.ts", import.meta.url)));
  });
  it("the Allow schedules page comes from ee/ exactly when its entry is there", () => {
    expect(!!eeAgent.Schedules).toBe(existsSync(new URL("../../../ee/src/web/agent.ts", import.meta.url)));
  });
});
