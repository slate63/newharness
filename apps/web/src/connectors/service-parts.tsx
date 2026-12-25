import type { ServerSettings, Service } from "@newharness/protocol";
import { type ReactNode, useEffect, useId, useState } from "react";
import { openInBrowser, useHostBlock } from "../host.ts";
import { call } from "../state/calls.ts";
import { connectors } from "../state/connectors.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { CopyButton } from "../ui/parts.tsx";

const words = strings.services;

/** A server that a workspace's file named, or that a plugin brought, gives way to a name of the person's own, so it takes none. */
export const takenNames = (): string[] => (connectors.get().list ?? []).filter((each) => !each.workspaceId && !each.plugin).map((each) => each.name);

/** What the administrator allowed already, so that nothing is asked twice. Null for others, and until it is known. */
export function useAdministratorLists(administrator: boolean): Pick<ServerSettings, "allowedPrivate" | "hostList"> | null {
  const [lists, setLists] = useState<Pick<ServerSettings, "allowedPrivate" | "hostList"> | null>(null);
  useEffect(() => {
    // Without them more is asked than needed, and the server still decides.
    if (administrator) call("server.settings", {}).then(setLists, () => setLists({ allowedPrivate: [], hostList: [] }));
  }, [administrator]);
  return lists;
}

/** Radio buttons, or only the words when there is nothing to choose. */
export function Choice<T extends string>({ label, value, options, onChange, help }: { label: string; value: T | undefined; options: { id: T; title: string }[]; onChange: (id: T) => void; help?: string }) {
  const id = useId();
  return (
    <div className="service-choice">
      <span className="field-label" id={id}>{label}</span>
      <div>
        {options.length === 1 ? <p>{options[0]?.title}</p> : (
          <div className="service-options" role="radiogroup" aria-labelledby={id}>
            {options.map((each) => <label key={each.id} className="radio"><input type="radio" name={id} checked={each.id === value} onChange={() => onChange(each.id)} /><span>{each.title}</span></label>)}
          </div>
        )}
        {help && <p className="help" aria-live="polite">{help}</p>}
      </div>
    </div>
  );
}

export function Tick({ label, help, checked, onChange }: { label: string; help: string; checked: boolean; onChange: (checked: boolean) => void }) {
  const id = useId();
  return (
    <div className="service-tick">
      <label className="radio"><input type="checkbox" aria-describedby={id} checked={checked} onChange={(event) => onChange(event.target.checked)} /><span>{label}</span></label>
      <p className="help" id={id}>{help}</p>
    </div>
  );
}

type ServiceWay = Service["ways"][number];
/** What has to be done at the service first. A single thing needs no number. */
export function Steps({ steps }: { steps: ServiceWay["steps"] }) {
  const noBrowser = useHostBlock("open-browser");
  const step = ({ text, url, copy }: ServiceWay["steps"][number]): ReactNode => (
    <>
      <p>{text}</p>
      {url !== undefined && <Button small icon="link" blocked={noBrowser} onClick={() => openInBrowser(url)}>{words.openHost(new URL(url).host)}</Button>}
      {copy !== undefined && <div className="secret"><code tabIndex={0}>{copy}</code><CopyButton iconOnly small text={copy} /></div>}
    </>
  );
  const [only] = steps;
  return (
    <section className="service-steps" aria-label={words.before}>
      <h4 className="field-label">{words.before}</h4>
      {steps.length === 1 && only ? <div className="step-alone">{step(only)}</div> : <ol className="sign-in-steps">{steps.map((each) => <li key={each.text}>{step(each)}</li>)}</ol>}
    </section>
  );
}
