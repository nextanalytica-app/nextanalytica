/**
 * The meters without their prices (usage pricing 2026-12-05): each one's name, unit and free part, and the trial's
 * length. The public site imports this module and never the plan rules, so no unit price reaches its bundle; the plan rules,
 * in ee/, build `METERS` from these and add the tiers, so nothing is typed twice.
 */

export const METER_IDS = ["events", "orders", "ad_accounts", "runs"] as const;
export type Meter = (typeof METER_IDS)[number];

export interface MeterInfo {
  name: string;
  unit: readonly [one: string, many: string];
  /** Units a project has before it pays: a month's worth of a flow, a count of a stock. */
  free: number;
  /** A count at a moment (ad accounts connected), not a flow through the month. */
  stock?: true;
}

export const METER_INFO: Record<Meter, MeterInfo> = {
  events: { name: "Events", unit: ["event", "events"], free: 1_000_000 },
  orders: { name: "Orders and payments", unit: ["order", "orders"], free: 100 },
  ad_accounts: { name: "Ad accounts", unit: ["ad account", "ad accounts"], free: 1, stock: true },
  runs: { name: "Scheduled runs", unit: ["run", "runs"], free: 30 },
};

/** The pay-as-you-go trial: once per project, without a card, from the first time a project reaches past Free. */
export const TRIAL_DAYS = 14;

export const AD_ACCOUNT_NOTE = "An ad account is one connection to an ad platform, such as Google Ads or Meta Ads (one sign-in or one key). Each connection counts once, however many accounts it can read.";
