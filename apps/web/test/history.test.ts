import { describe, expect, it } from "vitest";
import { historyText } from "../src/lib/tools.ts";

describe("a source's history line in the Connections window", () => {
  it("says what happens next: importing, done, stopped and tried again a day later, or skipped for the other connection", () => {
    expect(historyText({ status: "running", from: "2021-03-14", reached: "2023-03-01" })).toBe("Importing, back to Mar 2023");
    expect(historyText({ status: "done", from: "2021-03-14", reached: "2021-03-14" })).toBe("From 2021-03-14");
    expect(historyText({ status: "failed", from: "2021-03-14", reached: "2023-03-01" })).toBe("Stopped after errors, back to Mar 2023. We try again a day later.");
    expect(historyText({ status: "skipped", from: null, reached: null })).toBe("Not imported: another account connected to this project imports it. To import this one's, disconnect the other.");
  });
});
