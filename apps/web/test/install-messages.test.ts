/** The setup message and the key message name the install's own addresses, even when /api/config failed once (lib/onboard.ts). */
import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
let answers: (() => unknown)[] = [];
vi.mock("../src/lib/api.ts", () => ({
  api: async (path: string) => {
    calls.push(path);
    if (path === "/agent-keys") return { key: "na_agent_x" };
    const next = answers.shift();
    if (!next) throw new Error("no answer");
    return next();
  },
}));
const { newKey, setupMessage } = await import("../src/lib/onboard.ts");

const own = { selfHosted: true, tag: "https://t.example.com", mcp: "https://mcp.example.com/mcp", app: "https://example.com", wizard: false, tagPackage: true };
const fail = () => { throw new Error("down"); };
const ours = /mcp\.nextanalytica\.app|dash\.nextanalytica\.app|@nextanalytica\/wizard|React Native/;
beforeEach(() => { calls.length = 0; answers = []; });

describe("a self-host's setup and key messages", () => {
  it("a failed /api/config is not remembered: the next message asks again and names the install's address", async () => {
    const qc = new QueryClient();
    answers = [fail, () => own];
    expect(await setupMessage("shop.io", qc)).toContain("mcp.nextanalytica.app"); // the failed one: the defaults
    const m = await setupMessage("shop.io", qc);
    expect(m).toContain(own.mcp);
    expect(m).not.toMatch(ours);
    expect(calls.filter(c => c === "/config")).toHaveLength(2);
  });
  it("the key message too", async () => {
    const qc = new QueryClient();
    answers = [fail, () => own];
    await newKey("shop.io", "write", undefined, qc);
    const k = await newKey("shop.io", "write", undefined, qc);
    expect(k).toContain(own.mcp);
    expect(k).not.toContain("mcp.nextanalytica.app");
  });
  it("with the config already in the app's cache, nothing is asked and the messages name the install's address", async () => {
    const qc = new QueryClient();
    qc.setQueryData(["config"], own);
    const m = await setupMessage("shop.io", qc);
    expect(m).toContain(own.mcp);
    expect(m).not.toMatch(ours);
    expect(await newKey("shop.io", "write", undefined, qc)).toContain(own.mcp);
    expect(calls.filter(c => c === "/config")).toHaveLength(0);
  });
});
