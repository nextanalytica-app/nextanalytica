/**
 * People: one person, finding people, saved cohorts and erasing a visitor (GDPR).
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { z } from "zod";
import { computeCohort, findPeople, forgetPerson, getPerson, previewForget, SpecError, type CohortRef, type ConversionDef, type ProjectContext, dropCohort } from "@nextanalytica/data";
import { can } from "@nextanalytica/core/policy";
import { AccessError } from "../store.ts";
import { type Kit, COHORT_FRESH_MS, confirm, project, replaces, ro, rule } from "./kit.ts";

export function registerPeopleTools(k: Kit) {
  const { s, d, run, now } = k;
  const cohortRef = cohortRefOf(k);
  s.registerTool("get_person", {
    title: "Get person",
    description: "One person (a visitor who consented or a user the site identified): properties, ids, groups, visits, and their latest 100 events, by a user id, a distinct id or a person id.",
    inputSchema: { project, id: z.string().min(1).max(200) }, annotations: ro,
  }, async a => run("get_person", a.project, "read", async p => getPerson(p.ch, (await d.store.load(p.id, now())).ctx, a.id)));

  s.registerTool("find_people", {
    title: "Find people",
    description: "People who did something (a page, an event or a conversion), at least min_times, optionally without another step, optionally with a property, in a period, optionally only those in a saved cohort: how many, and up to 50 of them. Only consented or identified people.",
    inputSchema: { project, ...rule, cohort: z.string().optional().describe("A cohort key from get_context."), limit: z.number().int().min(1).max(50).optional() }, annotations: ro,
  }, async a => run("find_people", a.project, "read", async p => {
    const l = await d.store.load(p.id, now());
    const { project: _p, cohort, ...spec } = a;
    return findPeople(p.ch, l.ctx, spec, l.defs, cohort ? await cohortRef(p, cohort, l) : undefined);
  }));
}

/** A saved cohort, its membership computed again first when it is more than an hour old. */
export function cohortRefOf(k: Kit) {
  const { d, now } = k;
  return async function cohortRef(p: { id: string; ch: ClickHouseClient; chw: ClickHouseClient }, key: string, l: { ctx: ProjectContext; defs: ConversionDef[] }): Promise<CohortRef> {
    const c = await d.store.cohort(p.id, key);
    if (!c) {
      const all = await d.store.cohorts(p.id);
      throw new SpecError(`No cohort "${key}" in this project.`, all.length ? `Its cohorts: ${all.map(x => x.key).join(", ")}.` : "It has none yet; save_cohort makes one.");
    }
    if (c.computed_at && now().getTime() - Date.parse(c.computed_at.replace(" ", "T") + "Z") < COHORT_FRESH_MS) return { key, computed_at: c.computed_at };
    const fresh = await computeCohort(p.chw, l.ctx, key, c.definition, l.defs, now());
    await d.store.cohortComputed(p.id, key, fresh.computed_at, fresh.size);
    return { key, computed_at: fresh.computed_at };
  };
}

export function registerCohortTools(k: Kit) {
  const { s, d, run, now } = k;
  s.registerTool("save_cohort", {
    title: "Save cohort",
    description: "Saves a group of people to come back to, by the same rules as find_people (what they did, didn't, how often, a property, a period). Saving an existing key replaces it, when you saved it (or you are an owner or admin). Then find_people with cohort lists them; when the saved count is more than an hour old, that read counts it again.",
    inputSchema: { project, key: z.string().regex(/^[a-z0-9_-]{1,40}$/).describe("Short and stable, like pricing_no_demo."), name: z.string().min(1).max(60), ...rule },
    annotations: { ...replaces, idempotentHint: true },
  }, async a => run("save_cohort", a.project, "save_cohort", async p => {
    const l = await d.store.load(p.id, now());
    const { project: _p, key, name, ...definition } = a;
    // replacing a cohort is removing it: only its saver, or an owner or admin, as delete_cohort checks
    const by = await d.store.cohortCreator(p.id, key);
    if (by && by !== d.memberId && !can(p.role, "delete_any_cohort")) throw new AccessError("Only the member who saved this cohort, or an owner or admin, can replace it. Save yours under another key.");
    const c = await computeCohort(p.chw, l.ctx, key, definition, l.defs, now());
    await d.store.saveCohort(p.id, d.memberId, { key, name, definition, ...c });
    return { key, name, people: c.size, note: "Only consented or identified people are in a cohort. find_people with this cohort lists them." };
  }));

  s.registerTool("delete_cohort", {
    title: "Delete cohort",
    description: "Deletes a saved cohort: its definition and its list of people. The member who saved it, or an owner or admin, can. The people themselves stay.",
    inputSchema: { project, key: z.string().regex(/^[a-z0-9_-]{1,40}$/) }, annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, async a => run("delete_cohort", a.project, "save_cohort", async p => {
    const by = await d.store.cohortCreator(p.id, a.key);
    if (!by) throw new SpecError(`No cohort "${a.key}" in this project.`);
    if (by !== d.memberId && !can(p.role, "delete_any_cohort")) throw new AccessError("Only the member who saved this cohort, or an owner or admin, can delete it.");
    await d.store.deleteCohort(p.id, a.key);
    await dropCohort(p.chw, p.id, a.key);
    return { deleted: a.key };
  }));

  s.registerTool("forget_person", {
    title: "Forget person",
    description: "Erases one of the site's visitors for good, when they ask for it (GDPR): the person and every id they had are gone from every answer at once, and from storage within 30 days. Takes the person id, user id or distinct id. Owners and admins only. Without confirm: true it shows what would go and erases nothing; with it, the erasure can't be undone.",
    inputSchema: { project, id: z.string().min(1).max(200), confirm },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, async a => {
    if (a.confirm !== true) return run("forget_person", a.project, "forget_person", async p => { // the preview: nothing is written
      const l = await d.store.load(p.id, now());
      const v = await previewForget(p.ch, l.ctx, a.id);
      if (!v) throw new SpecError("No one with that id in this project.");
      return { erased: false, ...v, ask: `Erase the visitor ${a.id} from ${l.project.domain ?? l.project.name} for good? That is ${v.events} ${v.events === 1 ? "event" : "events"} and ${v.ids} ${v.ids === 1 ? "id" : "ids"} (browsers and devices). It can't be undone.`, next: "Only if the person says yes, call again with confirm: true." };
    }, { audit: false, clear: false });
    return run("forget_person", a.project, "forget_person", async p => {
      const l = await d.store.load(p.id, now());
      const { distinctIds, ...out } = await forgetPerson(p.chw, l.ctx, a.id, now()); // their other ids stay with us
      await d.store.recordErasure(p.id, d.memberId, out.forgotten, distinctIds);
      return out;
    });
  });
}
