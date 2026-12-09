/**
 * Browser, OS, brand and bots from the user agent, read at the edge and then dropped: only these words are
 * kept, never the string, and never the device's model (with the rest it would narrow a visitor to a few people).
 */
import { botVerdict } from "./bots";

export type Ua = { browser: string; browserVersion: string; os: string; osVersion: string; brand: string; bot: string };

const major = (v?: string) => (v ?? "").split(/[._]/)[0] ?? "";

export function parseUa(ua: string): Ua {
  const m = (re: RegExp) => ua.match(re)?.[1];
  // The user agent's own verdict (bots.ts); the edge adds the tracker's automation flag and the network's.
  const bot = ua ? botVerdict({ ua })?.name ?? "" : "";
  let browser = "", browserVersion = "";
  for (const [re, name] of [[/Edg(?:e|A|iOS)?\/([\d.]+)/, "Edge"], [/OPR\/([\d.]+)/, "Opera"], [/SamsungBrowser\/([\d.]+)/, "Samsung Internet"], [/(?:Firefox|FxiOS)\/([\d.]+)/, "Firefox"], [/(?:Chrome|CriOS)\/([\d.]+)/, "Chrome"], [/Version\/([\d.]+).*Safari/, "Safari"]] as [RegExp, string][]) {
    const v = m(re);
    if (v) { browser = name; browserVersion = major(v); break; }
  }
  let os = "", osVersion = "";
  if (/iPad/.test(ua)) { os = "iPadOS"; osVersion = major(m(/OS ([\d_]+)/)); }
  else if (/iPhone|iPod/.test(ua)) { os = "iOS"; osVersion = major(m(/OS ([\d_]+)/)); }
  else if (/Android/.test(ua)) { os = "Android"; osVersion = major(m(/Android ([\d.]+)/)); }
  else if (/Windows NT/.test(ua)) { os = "Windows"; osVersion = major(m(/Windows NT ([\d.]+)/)); }
  else if (/CrOS/.test(ua)) os = "ChromeOS";
  else if (/Mac OS X/.test(ua)) { os = "macOS"; osVersion = major(m(/Mac OS X ([\d_]+)/)); }
  else if (/Linux/.test(ua)) os = "Linux";
  const brand = /iPhone|iPad|iPod|Macintosh/.test(ua) ? "Apple" : /SM-|Samsung/.test(ua) ? "Samsung" : /Pixel/.test(ua) ? "Google"
    : /Huawei|HUAWEI/.test(ua) ? "Huawei" : /Redmi|Xiaomi|\bMi \d/.test(ua) ? "Xiaomi" : /OnePlus/.test(ua) ? "OnePlus" : /Motorola|moto /.test(ua) ? "Motorola" : "";
  return { browser, browserVersion, os, osVersion, brand, bot };
}

/**
 * The device class from the user agent, for an event whose tracker didn't say (the tracker's own guess wins: an iPad
 * says it is a Mac): tablet, mobile, desktop, or other when there is no user agent or it is a bot.
 */
export function deviceOf(ua: string | undefined): "desktop" | "mobile" | "tablet" | "other" {
  if (!ua || botVerdict({ ua })) return "other";
  if (/iPad|Tablet|Android(?!.*Mobile)/i.test(ua)) return "tablet";
  if (/Mobi|iPhone|iPod|Android/i.test(ua)) return "mobile";
  return "desktop";
}
