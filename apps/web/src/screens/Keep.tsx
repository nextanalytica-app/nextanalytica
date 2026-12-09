/**
 * Storage: "Keep a longer history" (BACKLOG E12.4, §18 storage, D16, D17; prototype `upgradePage`). No prices yet:
 * a person picks a length and we record it as interest. Nothing is charged and the kept window doesn't change.
 */
import { useState } from "react";
import { keptFor, label, type Project } from "../lib/api.ts";
import { useAskKeep, useKeep } from "../lib/queries.ts";
import { Icon } from "../lib/icons.tsx";
import { StageHead } from "../ui/kit.tsx";

const OPTIONS: Record<number, [string, string]> = {
  90: ["90 days", "A full quarter, to compare with the one before"],
  365: ["1 year", "Compare with the same month last year"],
  760: ["25 months", "Two full years back, like Google Analytics"],
};

export function Keep({ p }: { p: Project }) {
  const q = useKeep(p.id), ask = useAskKeep(p.id);
  const [pick, setPick] = useState<number | null>(null);
  // a year when it is longer than what the project keeps, else the first option there is (the API takes only those)
  const k = q.data, chosen = pick ?? k?.asked ?? (k?.options.includes(365) ? 365 : k?.options[0]);

  return <>
    <StageHead eyebrow="Storage" title="Keep a longer history" />
    {!k ? <p className="none">{q.error ? q.error.message : "Loading"}</p> : <>
      <p className="lede">Right now we keep the last {keptFor(k.keepDays)} of events for {label(p)}, for free. Keeping more will be a paid option. Pick how long you’d like. Nothing is charged now.</p>
      <div className="keepopts" role="radiogroup" aria-label="How long to keep">
        {k.options.map(d => <button key={d} type="button" role="radio" aria-checked={chosen === d} className={`srow${chosen === d ? " on" : ""}`} onClick={() => setPick(d)}>
          <i className="radio" /><span className="lt"><span className="ln">{OPTIONS[d]?.[0] ?? `${d} days`}</span><span className="ls">{OPTIONS[d]?.[1]}</span></span>
        </button>)}
      </div>
      {k.asked && (pick === null || pick === k.asked)
        ? <div className="srow status"><span className="ck"><Icon n="check" /></span><span className="lt"><span className="ln">We’ll tell you when it’s ready</span><span className="ls">{OPTIONS[k.asked]?.[0]}, nothing is charged now</span></span></div>
        : <button className="btn dark wide" type="button" disabled={ask.isPending || chosen === undefined} onClick={() => chosen !== undefined && ask.mutate(chosen)}>Tell me when it’s ready</button>}
    </>}
  </>;
}
