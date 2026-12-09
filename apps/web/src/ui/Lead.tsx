/** A page's headline over its grey state line; the words enter one by one (motion.css). */
import { Fragment, type ReactNode } from "react";

/**
 * `live` puts the pulsing dot before the line (the project page once its site is live). The headline is the page's
 * h1, styled as the line it was (app.css resets the heading's size and margins).
 */
export const Lead = ({ title, sub, live }: { title: string; sub: ReactNode; live?: boolean }) => (
  <div className="lead">
    <h1>{title.split(" ").map((w, i) => <Fragment key={i}><span className="w" style={{ ["--w" as string]: i }}>{w}</span>{" "}</Fragment>)}</h1>
    {live ? <span className="livel"><i className="livedot" />{sub}</span> : <span className="lsub2">{sub}</span>}
  </div>
);
