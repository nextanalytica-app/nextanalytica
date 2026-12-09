/**
 * Writes to a project's settings and the team's memory: conversions, timeline notes, memory, the goal, insights and
 * campaign links.
 */
import { z } from "zod";
import { type ConversionDef, CLICK_KEY, clickEvent, tagGoals } from "@nextanalytica/data";
import { CONFIG_LIMITS, SELECTOR_RULE } from "@nextanalytica/tracker/config";
import { checkConfig } from "@nextanalytica/tracker/config-check";
import { scrubText } from "@nextanalytica/platform/logger";
import { AccessError } from "../store.ts";
import { type Kit, confirm, day, project, replaces, w, wSame } from "./kit.ts";

/**
 * What's wrong with a conversion's rule, in words the agent can act on; undefined when nothing is. A rule is exactly
 * one kind; a click rule is checked as the tag's config is on the edge (checkConfig), so what is saved is what the tag
 * runs, never a selector the edge would drop.
 */
function ruleProblem(c: { key: string; rule: ConversionDef["rule"]; value?: ConversionDef["value"] }): string | undefined {
  // by truthiness: an empty event, form, path or selector is no kind (and would break a recount)
  const r = c.rule, kinds = [r.event, r.form, r.path, r.order === true, r.click].filter(Boolean).length;
  if (kinds !== 1) return `The rule of "${c.key}" has ${kinds ? "more than one kind" : "no kind"}: a rule is exactly one of event, form, path, order or click.`;
  if (!r.click) return;
  if (r.click.length > CONFIG_LIMITS.selector || !SELECTOR_RULE.test(r.click))
    return `The click rule of "${c.key}" isn't a selector the tag takes: up to ${CONFIG_LIMITS.selector} characters of tags, #ids, .classes, *, the combinators (space > + ~), lists and attributes by presence or exact value; no :pseudo-classes, no ^= or *=, never the value attribute.`;
  if (!CLICK_KEY.test(c.key)) return `The key "${c.key}" can't be a click conversion's: up to 29 of a-z, 0-9 and _ (no -), as the tag sends it as the event ${clickEvent(c.key)}.`;
  if (c.value && "from" in c.value) return `A click carries no value of its own: give "${c.key}" a fixed value or none.`;
  if (!checkConfig({ g: tagGoals([c]) }).g?.length) return `The tag wouldn't take the click rule of "${c.key}": a fixed value is between 0 and 1,000,000,000 in its currency, a currency three letters.`;
}

export function registerWriteTools(k: Kit) {
  const { s, d, run, now, confirmed } = k;
  s.registerTool("set_conversions", {
    title: "Set conversions",
    description: "Sets what counts as a conversion for this project (replaces the list). A rule is exactly one of: {event} a custom event, {form, step} a form submit, {path} a page (end with * for a prefix), {order: true}, or {click: \"<CSS selector>\"} a click on what the selector names, switched on in the tag without code and counted from when it is set (never earlier clicks). Owners and admins only. Without confirm: true nothing changes, and the answer has the question for the person.",
    inputSchema: {
      project,
      conversions: z.array(z.object({
        key: z.string().regex(/^[a-z0-9_-]{1,40}$/), label: z.string().min(1).max(60), kind: z.enum(["signup", "lead", "purchase", "other"]),
        rule: z.object({ event: z.string().optional(), form: z.string().optional(), step: z.enum(["start", "submit"]).optional(), path: z.string().optional(), order: z.boolean().optional(),
          click: z.string().optional().describe("A CSS selector: tags, #ids, .classes, *, the combinators (space > + ~), lists and attributes by presence or exact value; up to 120 characters. A click conversion's key is up to 29 of a-z, 0-9 and _.") }),
        value: z.union([z.object({ from: z.literal("event") }), z.object({ fixed: z.object({ amount_micros: z.number().int(), currency: z.string().length(3) }) })]).optional(),
      })).max(20),
      confirm,
    },
    annotations: { ...replaces, idempotentHint: true },
  }, async a => run("set_conversions", a.project, "set_conversions", async p => {
    for (const c of a.conversions) { const why = ruleProblem(c); if (why) throw new AccessError(`Nothing changed. ${why}`); }
    const l = await d.store.load(p.id, now());
    // the tag's clicks follow the list: switched on for a click conversion, off for one taken away. With the App API the
    // tag is told on every save (idempotent), so a retry after a failed sync always reaches it, a removal included.
    const clicks = a.conversions.some(c => c.rule.click), hadClicks = l.defs.some(x => x.rule.click);
    if (!d.api && clicks) throw new AccessError("Nothing changed. Click conversions can't be set on this server: the tag can't be told from here.");
    if (!d.api && hadClicks) throw new AccessError("Nothing changed. The conversions can't be changed on this server: the tag watches clicks for some of them and can't be told from here.");
    await confirmed(`Replace the conversions of ${l.project.domain ?? l.project.name} with ${a.conversions.length ? a.conversions.map(c => c.label).join(", ") : "none"}? Every kept day is counted again.`, a.confirm);
    await d.store.setConversions(p.id, d.memberId, a.conversions, l.ctx.today);
    // the worker counts the kept days again: one job per project, however often this is called (as a time zone change does)
    await d.store.queueRebuild(p.id);
    let tag = "";
    if (d.api) {
      try {
        await d.api.syncTag(d.memberId, p.id);
        tag = clicks ? " The tag counts clicks from now on (pages pick it up within minutes); clicks before now aren't counted, a recount included."
          : hadClicks ? " The tag no longer watches the removed clicks (pages pick it up within minutes)." : "";
      } catch (e) {
        console.warn(`[set_conversions] the tag wasn't told: ${scrubText((e as Error).message)}`);
        tag = " The conversions are saved, but the tag couldn't be told yet: call set_conversions again with the same list in a minute.";
      }
    }
    return { saved: a.conversions.map(c => c.key), note: `The kept ${l.ctx.keepDays} days are being counted again; numbers update within minutes.${tag}` };
  }));

  s.registerTool("add_note", {
    title: "Add timeline note",
    description: "Adds a dated event to the project's timeline (a launch, a price change, a campaign, a site change), so later answers can explain a jump.",
    inputSchema: { project, day, kind: z.enum(["launch", "campaign", "price", "sale", "outage", "site_change", "note"]), title: z.string().min(1).max(200), detail: z.string().max(2000).optional() },
    annotations: w,
  }, async a => run("add_note", a.project, "add_memory", async p => ({ id: await d.store.addNote(p.id, d.memberId, a) })));

  s.registerTool("remember", {
    title: "Save to team memory",
    description: "Saves a short note the person agreed to keep in the team's memory: a business fact, a decision, or what worked with its numbers.",
    inputSchema: { project, body: z.string().min(1).max(200), grp: z.enum(["business", "decisions", "results"]), insight_id: z.string().uuid().optional(), valid_until: day.optional() },
    annotations: w,
  }, async a => run("remember", a.project, "add_memory", async p => ({ id: await d.store.remember(p.id, d.memberId, a) })));

  s.registerTool("set_goal", {
    title: "Set goal",
    description: "Saves the project's one main goal as the person said it: what they want from the site, in their words (more bookings, more sales, more sign-ups), and by when if they say. It replaces the last goal.",
    inputSchema: { project, goal: z.string().min(1).max(300), by: day.optional() },
    annotations: { ...replaces, idempotentHint: true },
  }, async a => run("set_goal", a.project, "add_memory", async p => { await d.store.setGoal(p.id, d.memberId, { goal: a.goal, by: a.by }); return { ok: true, goal: await d.store.goal(p.id) }; }));

  s.registerTool("mark_insight", {
    title: "Mark insight",
    description: "Marks an insight seen, or dismissed (a dismissed subject stays quiet for you for 30 days).",
    inputSchema: { project, insight_id: z.string().uuid(), mark: z.enum(["seen", "dismissed"]) }, annotations: wSame,
  }, async a => run("mark_insight", a.project, "read", async p => { await d.store.markInsight(p.id, d.memberId, a.insight_id, a.mark); return { ok: true }; }));

  s.registerTool("link_campaign", {
    title: "Link campaign",
    description: "Records which utm_campaign an ad platform's campaign uses, for one describe_data lists under campaign_gaps, so its spend meets its conversions.",
    inputSchema: { project, source: z.enum(["google_ads", "meta_ads", "linkedin_ads", "tiktok_ads", "microsoft_ads"]), campaign_id: z.string().min(1), utm_campaign: z.string().min(1) },
    annotations: wSame,
  }, async a => run("link_campaign", a.project, "read", async p => { await d.store.linkCampaign(p.id, d.memberId, a); return { ok: true }; }));
}
