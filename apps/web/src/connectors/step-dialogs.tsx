import type { Connector } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { openInBrowser, useHostBlock } from "../host.ts";
import { call, explain } from "../state/calls.ts";
import { change } from "../state/connectors.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog, Dialog } from "../ui/dialog.tsx";
import { TextArea } from "../ui/field.tsx";
import { ActionButton, CopyButton, Loading, Notice } from "../ui/parts.tsx";
import { isWebAddress, valueNames, type Step } from "./form.ts";
import { SecretField } from "./named-values.tsx";

const words = strings.connectors;
type StepProps = { connector: Connector; onClose: () => void };

/** The dialog that moves a connector on. Switching on and trying again need none. */
export function StepDialog({ step, connector, onClose }: StepProps & { step: Step }) {
  if (step === "values") return <ValuesDialog connector={connector} onClose={onClose} />;
  if (step === "consent") return <ConsentDialog connector={connector} onClose={onClose} />;
  if (step === "sign-in") return <SignInDialog connector={connector} onClose={onClose} />;
  if (step === "host") return <HostDialog connector={connector} onClose={onClose} />;
  return null;
}

export function ValuesDialog({ connector, onClose }: StepProps) {
  const names = valueNames(connector);
  const [values, setValues] = useState<Record<string, string>>({});
  const [replacing, setReplacing] = useState<string[]>([]);
  const given = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== ""));
  const save = async (): Promise<void> => {
    if (await change(call("connectors.setValues", { id: connector.id, values: given }))) onClose();
  };
  return (
    <Dialog title={words.valuesTitle(connector.name)} onClose={onClose}>
      <p className="help">{connector.scope === "shared" && !connector.sharedCredential && `${words.valuesOwn} `}{words.secretHelp}</p>
      {names.map((name) => {
        const isMissing = connector.missingValues.includes(name);
        return <SecretField key={name} label={name} help={isMissing ? words.missing : undefined} saved={!isMissing && !replacing.includes(name)} value={values[name] ?? ""} onChange={(value) => setValues((all) => ({ ...all, [name]: value }))} onReplace={() => setReplacing([...replacing, name])} />;
      })}
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" blocked={Object.keys(given).length > 0 ? null : words.nothingTyped} action={save}>{words.saveValues}</ActionButton>
      </div>
    </Dialog>
  );
}

function ConsentDialog({ connector, onClose }: StepProps) {
  // What is agreed to is what was on screen when the dialog opened, even if the connector changes meanwhile.
  const [shown] = useState(connector.consent);
  const [hosts, setHosts] = useState(connector.hosts.join("\n"));
  const isProgram = connector.transport.type === "program";
  const agree = async (): Promise<void> => {
    const list = [...new Set(hosts.split("\n").map((line) => line.trim()).filter(Boolean))].slice(0, 20);
    if (await change(call("connectors.consent", { id: connector.id, consent: shown, ...(isProgram && { hosts: list }) }))) onClose();
  };
  return (
    <Dialog title={words.consentTitle(connector.name)} onClose={onClose}>
      <p>{isProgram ? words.consentProgram : words.consentRemote}</p>
      <pre className="subject" tabIndex={0}><code>{shown}</code></pre>
      <p>{isProgram ? words.consentSees : words.consentRemoteSees}</p>
      {connector.sharedCredential && <Notice>{words.credentialNote}</Notice>}
      {isProgram && <TextArea label={words.hosts} help={words.hostsHelp} className="mono" rows={3} spellCheck={false} value={hosts} onChange={setHosts} />}
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" action={agree}>{words.agree}</ActionButton>
      </div>
    </Dialog>
  );
}

function HostDialog({ connector, onClose }: StepProps) {
  const [host] = useState(connector.wantsHost);
  return <ConfirmDialog title={words.hostTitle} text={words.hostText(connector.name, host)} action={words.allowHost(host)} onClose={onClose} onConfirm={() => void change(call("connectors.allowHost", { id: connector.id, host })).then((done) => done && onClose())} />;
}

/** Shows where the sign-in leads before opening it. The browser allows a new tab only straight after a click. */
function SignInDialog({ connector, onClose }: StepProps) {
  const [state, setState] = useState<{ url: string | null; problem: string | null; opened: boolean }>({ url: null, problem: null, opened: false });
  const noBrowser = useHostBlock("open-browser");
  const { id, name } = connector;
  useEffect(() => {
    let wanted = true;
    call("connectors.signIn", { id }).then(({ url }) => wanted && setState({ url, problem: null, opened: false }), (error: unknown) => wanted && setState({ url: null, problem: explain(error), opened: false }));
    return () => {
      wanted = false;
    };
  }, [id]);
  const finished = state.opened && (connector.signedIn || connector.state !== "needs-sign-in");
  useEffect(() => {
    if (finished) onClose();
  }, [finished, onClose]);
  const { url } = state;
  const safe = url !== null && isWebAddress(url);
  return (
    <Dialog title={words.signInTitle(name)} onClose={onClose}>
      {state.problem && <Notice tone="error">{state.problem}</Notice>}
      {!url && !state.problem && <Loading />}
      {url && (safe ? (
        <>
          <p>{words.signInText(new URL(url).host)}</p>
          <FullAddress url={url} />
          {state.opened && <Loading label={words.waiting} />}
        </>
      ) : <Notice tone="error">{words.badAddress}</Notice>)}
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <Button look="primary" blocked={safe ? noBrowser : strings.loading} onClick={() => { if (url) openInBrowser(url); setState((previous) => ({ ...previous, opened: true })); }}>{words.openPage}</Button>
      </div>
    </Dialog>
  );
}

export function FullAddress({ url }: { url: string }) {
  return <div className="secret"><span className="card-label">{words.address}</span><code className="full-address">{url}</code><CopyButton iconOnly small text={url} /></div>;
}
