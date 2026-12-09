import { Platform } from "react-native";
import { RELEASE_LABEL, type AppContext } from "@nextanalytica/tracker/wire";
import { VERSION } from "./env";

/** An app id as the edge takes it (wire-check.ts `APP_ID`, which this bundle can't import: it carries zod). */
export const APP_ID = /^[A-Za-z0-9._-]{1,200}$/;

export type AppInput = { appId?: string; version?: string; build?: string; release?: string };
export type AppFacts = { app: AppContext; release?: string; userAgent: string };
type Mod = Record<string, any>;

/** Expo's modules the app has (optional peers); a missing one is undefined, and what it would tell is left out. */
function expo(): { application?: Mod; constants?: Mod; device?: Mod; updates?: Mod } {
  const m: Record<string, Mod | undefined> = {};
  // Each require stands alone in its try, so Metro bundles the module when the app has it and skips it when not.
  try { m.application = require("expo-application"); } catch { /* not installed */ }
  try { m.constants = require("expo-constants"); } catch { /* not installed */ }
  try { m.device = require("expo-device"); } catch { /* not installed */ }
  try { m.updates = require("expo-updates"); } catch { /* not installed */ }
  return m;
}
const text = (v: unknown, n: number) => (typeof v === "string" || typeof v === "number") && String(v) ? String(v).slice(0, n) : undefined;
/** What a header can carry and the User-Agent's own punctuation can't be confused with. */
const plain = (s: string) => s.replace(/[^\x20-\x7e]|[();]/g, "").replace(/\s+/g, " ").trim();

export const userAgent = (os: string, osv?: string, dm?: string) =>
  `nextanalytica-react-native/${VERSION} (${[`${os}${osv ? ` ${plain(osv)}` : ""}`, dm && plain(dm)].filter(Boolean).join("; ")})`;

/**
 * The app the SDK runs in: its id (the iOS bundle id or Android application id), version and build (expo-application,
 * else what the app passes), the system and its version, the model (expo-device, else what React Native's Platform
 * says), and whether it is a development build: `__DEV__`, or a simulator or emulator (expo-device's `isDevice`); when
 * neither can tell, a release. The release is `version+build`, with `.ota-` and the update's first 8 characters when
 * expo-updates runs an over-the-air update, unless the app names its own.
 *
 * In Expo Go, expo-application describes Expo Go itself: the app's own id and version come from its config there.
 * A reason instead of facts: the SDK can't run here (the web, or no app id).
 */
export function appFacts(o: AppInput): AppFacts | string {
  const pl = Platform.OS;
  if (pl !== "ios" && pl !== "android") return `@nextanalytica/react-native does nothing on ${String(pl)}: on the web, use the tag (https://nextanalytica.app/docs/tracking/installation).`;
  const { application: A, constants, device: D, updates: U } = expo();
  const C = constants?.default ?? constants;
  const go = C?.executionEnvironment === "storeClient";
  const cfg = go ? C?.expoConfig : undefined, native = pl === "ios" ? cfg?.ios : cfg?.android;
  const id = o.appId ?? (go ? (pl === "ios" ? native?.bundleIdentifier : native?.package) : A?.applicationId);
  if (typeof id !== "string" || !APP_ID.test(id)) return "@nextanalytica/react-native sends nothing: it has no app id. Install expo-application or pass appId to init.";
  const v = text(o.version ?? (go ? cfg?.version : A?.nativeApplicationVersion), 40);
  const b = text(o.build ?? (go ? (pl === "ios" ? native?.buildNumber : native?.versionCode) : A?.nativeBuildVersion), 40);
  const pc = (Platform as { constants?: Record<string, unknown> }).constants ?? {};
  const os = pl === "ios" ? "iOS" : "Android";
  const osv = text(D?.osVersion ?? (pl === "android" ? pc.Release : Platform.Version), 20);
  const dm = text(D?.modelName ?? D?.modelId ?? (pl === "android" ? pc.Model : undefined), 60);
  const dev = (globalThis as { __DEV__?: unknown }).__DEV__ === true || D?.isDevice === false;
  const app = Object.fromEntries(Object.entries({ id, pl, v, b, os, osv, dm, dev }).filter(([, x]) => x !== undefined)) as AppContext;
  let release = o.release;
  const ota = U?.isEmbeddedLaunch === false && typeof U.updateId === "string" ? U.updateId.slice(0, 8) : "";
  const base = [v, b].filter(Boolean).join("+");
  if (!release && ota && base && RELEASE_LABEL.test(`${base}.ota-${ota}`)) release = `${base}.ota-${ota}`;
  return { app, release, userAgent: userAgent(os, osv, dm) };
}
