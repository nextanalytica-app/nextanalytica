/** What t.js hands over: the conversion's key, an order's reference, the consent now, and a sender of `heard_from`. */
export type SurveyHost = { k: string; r?: string; c(): boolean | null; s(p: Record<string, string>): void };
