import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { APP_ID } from "@nextanalytica/tracker/wire-check";
import { launch } from "./harness";

const KEY = "na_TestKey1234";

describe("the app and its versions", () => {
  it("a release build sends ap with dev false and the auto release", async () => {
    const a = await launch();
    a.sdk.init(KEY);
    a.sdk.screen("Home");
    await a.background();
    expect(a.sent).toHaveLength(1);
    expect(a.sent[0]!.url).toBe("https://t.nextanalytica.app/e");
    const { k, c } = a.sent[0]!.batch;
    expect(k).toBe(KEY);
    expect(c.ap).toEqual({ id: "com.example.shop", pl: "ios", v: "1.4.0", b: "57", os: "iOS", osv: "17.4", dm: "iPhone 15", dev: false });
    expect(c.rl).toBe("1.4.0+57");
  });

  it("__DEV__ makes dev true", async () => {
    const a = await launch({ dev: true });
    a.sdk.init(KEY);
    a.sdk.screen("Home");
    await a.background();
    expect(a.sent[0]!.batch.c.ap!.dev).toBe(true);
  });

  it("expo-device on a simulator makes dev true", async () => {
    const a = await launch({ device: { isDevice: false, modelName: "iPhone 15", osVersion: "17.4" } });
    a.sdk.init(KEY);
    a.sdk.screen("Home");
    await a.background();
    expect(a.sent[0]!.batch.c.ap!.dev).toBe(true);
  });

  it("expo-updates appends .ota- and 8 characters", async () => {
    const a = await launch({ updates: { updateId: "3f2a1b9c-5d6e-4f70-8a9b-0c1d2e3f4a5b", isEmbeddedLaunch: false } });
    a.sdk.init(KEY);
    a.sdk.screen("Home");
    await a.background();
    expect(a.sent[0]!.batch.c.rl).toBe("1.4.0+57.ota-3f2a1b9c");
  });

  it("the build the app shipped with has no .ota-, and the app's own release wins", async () => {
    const a = await launch({ updates: { updateId: "3f2a1b9c-5d6e-4f70-8a9b-0c1d2e3f4a5b", isEmbeddedLaunch: true } });
    a.sdk.init(KEY);
    a.sdk.screen("Home");
    await a.background();
    expect(a.sent[0]!.batch.c.rl).toBe("1.4.0+57");
    const b = await launch({ updates: { updateId: "3f2a1b9c-5d6e-4f70-8a9b-0c1d2e3f4a5b", isEmbeddedLaunch: false } });
    b.sdk.init(KEY, { release: "2026.11.19" });
    b.sdk.screen("Home");
    await b.background();
    expect(b.sent[0]!.batch.c.rl).toBe("2026.11.19");
  });

  it("the User-Agent header is the SDK's", async () => {
    const a = await launch();
    a.sdk.init(KEY);
    a.sdk.screen("Home");
    await a.background();
    const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(a.sent[0]!.headers["User-Agent"]).toBe(`nextanalytica-react-native/${version} (iOS 17.4; iPhone 15)`);
    // React Native's fetch sends neither, and the edge takes an app batch only without them.
    expect(Object.keys(a.sent[0]!.headers).map((h) => h.toLowerCase())).not.toContain("origin");
    expect(a.sent[0]!.batch.c.v).toBe(version);
  });

  it("Android without expo-device: the OS version and model from Platform, kept to what a header can carry", async () => {
    const a = await launch({ os: "android", version: 34, constants: { Release: "14", Model: "Pixel 7 (Pro);\n" }, device: undefined });
    a.sdk.init(KEY);
    a.sdk.screen("Home");
    await a.background();
    expect(a.sent[0]!.batch.c.ap).toMatchObject({ pl: "android", os: "Android", osv: "14", dm: "Pixel 7 (Pro);\n", dev: false });
    expect(a.sent[0]!.headers["User-Agent"]).toMatch(/^nextanalytica-react-native\/[\d.]+ \(Android 14; Pixel 7 Pro\)$/);
  });

  it("without expo-application the app passes its id, version and build", async () => {
    const a = await launch({ application: undefined });
    a.sdk.init(KEY, { appId: "com.example.shop", version: "2.0.0", build: "3" });
    a.sdk.screen("Home");
    await a.background();
    expect(a.sent[0]!.batch.c.ap).toMatchObject({ id: "com.example.shop", v: "2.0.0", b: "3" });
    expect(a.sent[0]!.batch.c.rl).toBe("2.0.0+3");
  });

  it("in Expo Go the app's id is its own, from its config, not Expo Go's", async () => {
    const a = await launch({
      dev: true, application: { applicationId: "host.exp.Exponent", nativeApplicationVersion: "2.33.1" },
      expoConstants: { executionEnvironment: "storeClient", expoConfig: { version: "1.4.0", ios: { bundleIdentifier: "com.example.shop" }, android: { package: "com.example.shop.android" } } },
    });
    a.sdk.init(KEY);
    a.sdk.screen("Home");
    await a.background();
    expect(a.sent[0]!.batch.c.ap).toMatchObject({ id: "com.example.shop", v: "1.4.0", dev: true });
  });

  it("without an app id nothing is sent, and a development build says why once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const a = await launch({ application: undefined, dev: true });
    const t = a.sdk.init(KEY);
    t.screen("Home");
    a.sdk.track("x");
    await a.background();
    expect(a.sent).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toMatch(/appId/);
    warn.mockRestore();
  });

  it("on the web the SDK does nothing and says so once in development", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const a = await launch({ os: "web", dev: true });
    a.sdk.init(KEY);
    a.sdk.init(KEY);
    a.sdk.screen("Home");
    await a.background();
    expect(a.sent).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toMatch(/tag/);
    warn.mockRestore();
  });

  it("an app id is checked as the edge checks it", async () => {
    const { APP_ID: ours } = await import("../src/device");
    expect(ours.source).toBe(APP_ID.source);
  });
});
