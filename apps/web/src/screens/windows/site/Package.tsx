/**
 * Use the package (a fold under the tag card, was Tracking's By hand): pick the platform, then the JavaScript SDK
 * (install, init once, the API host), the framework's component with the token filled in, or where to paste the tag
 * line on a site builder. Only while the package is on npm (`config.tagPackage`, TAG_PACKAGE_PUBLISHED), as before.
 */
import { useState } from "react";
import type { Project } from "../../../lib/api.ts";
import { useConfig, useInstall } from "../../../lib/queries.ts";
import { FW, pasteWhere, PLAT, PLATFORMS, PM, sdkInit, type Pm } from "../../../lib/tag.ts";
import { toast } from "../../../ui/kit.tsx";
import { CodeBox, Fold, IconBtn, Line, Note, Pill, Select } from "../../../ui/win.tsx";
import { copyText } from "./clip.ts";

const PLATFORM_OPTIONS = PLATFORMS.flatMap(([, l]) => l.map(([id, name]) => ({ value: id, label: name })));
const PM_OPTIONS = (Object.keys(PM) as Pm[]).map(k => ({ value: k, label: k }));

const Copyable = ({ code, foot }: { code: string; foot: string }) => (
  <CodeBox code={code} foot={foot}><Pill onClick={() => copyText(code)} done="Copied">Copy</Pill></CodeBox>
);

export function UsePackage({ p }: { p: Project }) {
  const pkg = useConfig().data?.tagPackage;
  const { selfHosted, tag } = useInstall(), host = selfHosted ? tag : undefined;
  const [plat, setPlat] = useState("web");
  const [pm, setPm] = useState<Pm>("npm");
  if (!pkg) return null;
  const { nm, kind } = PLAT[plat]!, fw = FW[plat];
  return (
    <Fold title="Use the package">
      <div className="w-rows">
        <Line title="Platform" end={<Select label="Platform" value={plat} onChange={setPlat} options={PLATFORM_OPTIONS} />} />
        {kind !== "paste" && <Line title="Package manager" end={<Select label="Package manager" value={pm} onChange={setPm} options={PM_OPTIONS} />} />}
      </div>
      {kind === "web" && <>
        <Note>Install, then init once.</Note>
        <Copyable code={PM[pm]} foot="In your site’s folder" />
        <Copyable code={sdkInit(p.token, host)} foot="Once, when your site starts" />
        <div className="w-rows">
          <Line title="API host" value={tag} mono
            end={<IconBtn icon="copy" label="Copy API host" onClick={() => void copyText(tag).then(() => toast("API host copied"), () => undefined)} />} />
        </div>
      </>}
      {kind === "sdk" && <>
        <Note>Install the package in your {nm} project.</Note>
        <Copyable code={PM[pm]} foot={`In your ${nm} project`} />
        <Note>{fw ? <>Add the component in <code>{fw.file}</code>. {fw.note ? `${fw.note} ` : ""}It also counts pages opened without a reload.</> : `Start it once, at the root of your ${nm} app.`}</Note>
        <Copyable code={fw ? fw.code(p.token, host) : sdkInit(p.token, host)} foot={fw ? fw.file : "At the root of your app"} />
        <Note>Deploy and open your site: the first visit confirms the site is yours. Nothing after 30 seconds? Turn off your ad blocker and click to another page on the site.</Note>
      </>}
      {kind === "paste" && <Note>{pasteWhere(plat, selfHosted)}</Note>}
    </Fold>
  );
}
