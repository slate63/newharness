import type { Connector } from "@newharness/protocol";
import { useState } from "react";
import { call } from "../state/calls.ts";
import { change } from "../state/connectors.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog, Dialog } from "../ui/dialog.tsx";
import { TextArea } from "../ui/field.tsx";
import { ActionButton, Notice } from "../ui/parts.tsx";
import { accountPassword, appSecret, calendarLink, valueNames, type Step } from "./form.ts";
import { SecretField } from "./named-values.tsx";
import { SignInDialog } from "./sign-in-dialog.tsx";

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
  // Whoever opens this for an account wants to type its password or its address, so the field is there at once.
  const isAccount = connector.transport.type === "account";
  const takesPassword = isAccount && names.includes(accountPassword), takesLink = isAccount && names.includes(calendarLink), onlyLink = takesLink && !takesPassword;
  const labelOf = (name: string): string => (isAppSecret(name) ? strings.services.clientSecret : !isAccount ? name : name === calendarLink ? words.accountLink : words.accountPassword);
  const [replacing, setReplacing] = useState<string[]>(isAccount ? names : []);
  const given = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== ""));
  const isAppSecret = (name: string): boolean => name === appSecret && connector.transport.type === "remote" && connector.transport.clientSecret === true;
  // The secret of a client ID belongs to the shared app at the service, so it is nobody's own.
  const isOwn = connector.scope === "shared" && !connector.sharedCredential && !names.every(isAppSecret);
  const save = async (): Promise<void> => {
    if (await change(call("connectors.setValues", { id: connector.id, values: given }))) onClose();
  };
  return (
    <Dialog title={onlyLink ? words.linkTitle(connector.name) : takesPassword ? words.passwordTitle(connector.name) : words.valuesTitle(connector.name)} onClose={onClose}>
      <p className="help">{isOwn && `${words.valuesOwn} `}{[takesPassword && words.passwordHelp, takesLink && words.linkHelp].filter(Boolean).join(" ") || words.secretHelp}</p>
      {names.map((name) => {
        const isMissing = connector.missingValues.includes(name);
        return <SecretField key={name} label={labelOf(name)} help={isMissing ? words.missing : undefined} saved={!isMissing && !replacing.includes(name)} value={values[name] ?? ""} onChange={(value) => setValues((all) => ({ ...all, [name]: value }))} onReplace={() => setReplacing([...replacing, name])} />;
      })}
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" blocked={Object.keys(given).length > 0 ? null : takesPassword && !takesLink ? words.noPassword : words.nothingTyped} action={save}>{takesPassword && !takesLink ? words.savePassword : words.saveValues}</ActionButton>
      </div>
    </Dialog>
  );
}

function ConsentDialog({ connector, onClose }: StepProps) {
  // What is agreed to is what was on screen when the dialog opened, even if the connector changes meanwhile.
  const [shown] = useState(connector.consent);
  const proposed = connector.hosts.length === 0 && Boolean(connector.suggestedHosts?.length);
  const [hosts, setHosts] = useState((proposed ? connector.suggestedHosts ?? [] : connector.hosts).join("\n"));
  const isProgram = connector.transport.type === "program";
  const isAccount = connector.transport.type === "account";
  const agree = async (): Promise<void> => {
    const list = [...new Set(hosts.split("\n").map((line) => line.trim()).filter(Boolean))].slice(0, 20);
    if (await change(call("connectors.consent", { id: connector.id, consent: shown, ...(isProgram && { hosts: list }) }))) onClose();
  };
  return (
    <Dialog title={(isAccount ? words.consentAccountTitle : words.consentTitle)(connector.name)} onClose={onClose}>
      <p>{isProgram ? words.consentProgram : isAccount ? words.consentAccount : words.consentRemote}</p>
      <pre className="subject" tabIndex={0}><code>{shown}</code></pre>
      <p>{isProgram ? words.consentSees : isAccount ? words.consentAccountSees : words.consentRemoteSees}</p>
      {isProgram && connector.runsOn !== "server" && <Notice>{strings.commands.runsOn.whoReads}</Notice>}
      {connector.sharedCredential && <Notice>{words.credentialNote}</Notice>}
      {isProgram && <TextArea label={words.hosts} help={proposed ? `${words.hostsHelp} ${words.hostsProposed}` : words.hostsHelp} className="mono" rows={3} spellCheck={false} value={hosts} onChange={setHosts} />}
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" action={agree}>{words.agree}</ActionButton>
      </div>
    </Dialog>
  );
}

function HostDialog({ connector, onClose }: StepProps) {
  const [host] = useState(connector.wantsHost);
  return <ConfirmDialog title={words.hostTitle} text={(connector.transport.type === "program" ? strings.commands.runsOn.wantsHost : words.hostText)(connector.name, host)} action={words.allowHost(host)} onClose={onClose} onConfirm={() => void change(call("connectors.allowHost", { id: connector.id, host })).then((done) => done && onClose())} />;
}
