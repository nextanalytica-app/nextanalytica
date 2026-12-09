import { useId } from "react";
import { keptFor, type Pulse } from "../lib/api.ts";
import { Icon } from "../lib/icons.tsx";

const n = (x: number) => x.toLocaleString("en");

/**
 * Under the intro once the site is live: the window we keep, then the events stored in it.
 * The tooltip's words describe its trigger (aria-describedby). On the cloud, Upgrade sits inside the trigger, so Tab
 * reaches it next and the tooltip stays open while it has focus (`:focus-within`). A self-host has no paid option:
 * it keeps what its project's `retention_days` says (400 by default) and offers nothing to buy.
 */
export function Storage({ pulse, selfHosted, onUpgrade }: { pulse: Pulse; selfHosted: boolean; onUpgrade: () => void }) {
  const tip = useId();
  return (
    <section className="ustrip2">
      <p className="u-cell"><span>Storage</span><span className="u-tip" tabIndex={0} aria-describedby={tip}>Last {keptFor(pulse.keepDays)}
        {selfHosted
          ? <em><span className="tip-tx" id={tip} role="tooltip">This server keeps the last {keptFor(pulse.keepDays)} of events.</span></em>
          : <em><span className="tip-tx" id={tip} role="tooltip">We keep the last {keptFor(pulse.keepDays)} of events for free. Want a longer history? Keeping more will be a paid option.</span>
            <button className="tip-up" type="button" onClick={onUpgrade}>Upgrade <Icon n="fwd" /></button></em>}</span></p>
      <i className="u-rule" />
      <p className="u-cell grow one"><b>{n(pulse.eventsStored)}</b> {pulse.eventsStored === 1 ? "event" : "events"} stored</p>
    </section>
  );
}
