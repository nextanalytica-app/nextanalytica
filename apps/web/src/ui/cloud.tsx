/**
 * What a build without the cloud's parts shows where one would be: the line on what it gives, where it is, the way
 * there and what doesn't come along. The words are core's (`@nextanalytica/core/cloud`); the cloud's own build never
 * renders these.
 */
import { CLOUD_ACTION, CLOUD_FRESH, CLOUD_ONLY, CLOUD_SIGNUP } from "@nextanalytica/core/cloud";
import { IN_CLOUD } from "@nextanalytica/core/features";
import { Line, Section } from "./win.tsx";

/** Under a thing that is the cloud's: what it gives (when the place doesn't say it already), then the way to it. */
export const CloudNote = ({ gives }: { gives?: string }) => <p className="w-note">
  {gives && <>{gives} </>}{IN_CLOUD} <a className="w-inl" href={CLOUD_SIGNUP} target="_blank" rel="noreferrer">{CLOUD_ACTION}</a>. {CLOUD_FRESH}
</p>;

/** Everything only the cloud has, in one list, and the way to it. */
export const CloudOnly = () => <>
  <Section label="In nextanalytica Cloud">
    {CLOUD_ONLY.map(x => <Line key={x.id} title={<>{x.name}<small>{x.gives}</small></>} />)}
  </Section>
  <CloudNote />
</>;
