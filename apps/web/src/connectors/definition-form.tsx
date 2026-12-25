import type { Connector, ConnectorDraft, Service } from "@newharness/protocol";
import { useState } from "react";
import { call } from "../state/calls.ts";
import { putConnector } from "../state/connectors.ts";
import { strings } from "../strings.ts";
import { useAttemptHere } from "../ui/attempt-here.tsx";
import { Button } from "../ui/button.tsx";
import { TextArea, TextField } from "../ui/field.tsx";
import { type Instead, InsteadNotice } from "./instead.tsx";
import { appSecret, commandAsConfig, emptyForm, withFormValues, formOf, type EditableConnector, isWebAddress, nameIsValid, readForm, type ConnectorForm } from "./form.ts";
import { NamedValues, SecretField } from "./named-values.tsx";
import { runOn, RunsOnNew } from "./runs-on.tsx";
import { SharingFields, useSharing } from "./scope.tsx";

const words = strings.connectors;

type Props = {
  type: ConnectorForm["type"]; connector?: EditableConnector | null; onClose: () => void; onSaved: (connector: Connector) => void;
  /** For a new one: the command needs no program here, and what a program does that cannot run here. */
  onDraft?: (draft: ConnectorDraft) => void; onService?: (service: Service) => void;
};
/** Fills in one connector by hand, new or saved before. */
export function DefinitionForm({ type, connector = null, onClose, onSaved, onDraft, onService }: Props) {
  const [form, setForm] = useState<ConnectorForm>(() => (connector ? formOf(connector.name, connector.transport) : emptyForm(type)));
  const [sharing, setSharing] = useSharing(connector);
  /** The computer that is to run a new program, or null for the server. */
  const [device, setDevice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, attempt] = useAttemptHere();
  /** What was said about this command. Saving it once more goes on. */
  const [advice, setAdvice] = useState<{ command: string; instead: Instead } | null>(null);
  const command = `${form.command.trim()}\n${form.args}`;
  const instead = advice?.command === command ? advice.instead : null;
  const change = (next: Partial<ConnectorForm>): void => setForm((previous) => ({ ...previous, ...next }));
  const badName = form.name !== "" && !nameIsValid(form.name.trim());
  const badUrl = type === "remote" && !isWebAddress(form.url.trim());
  const reason = busy ? strings.saving : badName ? words.nameProblem : !form.name.trim() || (type === "program" && !form.command.trim()) ? strings.passwords.required : badUrl ? words.badUrl : form.hasSecret && !form.clientId.trim() ? strings.services.secretNeedsId : null;
  /** Whether there is nothing better than to save it as it is. */
  const isBest = async (): Promise<boolean> => {
    if (type !== "program" || !onDraft || instead) return true;
    const [draft] = await attempt(() => call("connectors.readConfig", { text: commandAsConfig(form) })) ?? [];
    if (draft?.transport.type === "remote") onDraft(withFormValues(draft, form));
    else if (draft?.instead) setAdvice({ command, instead: draft.instead });
    else return draft !== undefined;
    return false;
  };
  const save = async (): Promise<void> => {
    setBusy(true);
    if (!await isBest()) return setBusy(false);
    const { transport, values } = readForm(form);
    const saved = await attempt(() => call("connectors.save", {
      ...(connector && { id: connector.id }), name: form.name.trim(), scope: sharing.scope, transport, ...(sharing.scope === "shared" && { sharedCredential: sharing.sharedCredential }), ...(Object.keys(values).length > 0 && { values }),
    }));
    if (!saved) return setBusy(false);
    putConnector(saved);
    if (device !== null) await runOn(saved.id, device);
    setBusy(false);
    onSaved(saved);
  };
  return (
    <form onSubmit={(event) => { event.preventDefault(); if (!reason) void save(); }}>
      <TextField label={words.name} value={form.name} onChange={(name) => change({ name })} maxLength={60} problem={badName ? words.nameProblem : null} />
      {type === "remote" ? (
        <>
          <TextField label={words.url} type="url" value={form.url} onChange={(url) => change({ url })} help={words.urlHelp} maxLength={2000} spellCheck={false} problem={badUrl && !["", "https://"].includes(form.url.trim()) ? words.badUrl : null} />
          <NamedValues title={words.headers} pairs={form.pairs} onChange={(pairs) => change({ pairs })} />
          <TextField label={words.clientId} value={form.clientId} onChange={(clientId) => change({ clientId })} help={words.clientIdHelp} maxLength={500} spellCheck={false} autoComplete="off" />
          <label className="radio"><input type="checkbox" checked={form.hasSecret} onChange={(event) => change({ hasSecret: event.target.checked })} />{strings.services.hasSecret}</label>
          {form.hasSecret && <SecretField label={strings.services.clientSecret} help={words.secretHelp} saved={form.secretSaved && !connector?.missingValues.includes(appSecret)} value={form.secret} onChange={(secret) => change({ secret })} onReplace={() => change({ secretSaved: false })} />}
        </>
      ) : (
        <>
          <TextField label={words.command} value={form.command} onChange={(command) => change({ command })} help={words.commandHelp} maxLength={500} spellCheck={false} autoCapitalize="none" autoComplete="off" />
          <TextArea label={words.args} className="mono" value={form.args} onChange={(args) => change({ args })} help={words.argsHelp} rows={4} spellCheck={false} />
          <NamedValues title={words.environment} pairs={form.pairs} onChange={(pairs) => change({ pairs })} />
        </>
      )}
      <SharingFields sharing={sharing} onChange={setSharing} fixed={connector !== null} />
      {problem}
      {instead && onService && <div role="status"><InsteadNotice instead={instead} onService={onService} /></div>}
      {type === "program" && !connector && <RunsOnNew device={device} onChoose={setDevice} replaced={instead !== null} />}
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <Button type="submit" look="primary" needsServer blocked={reason}>{instead ? strings.services.saveAnyway : strings.save}</Button>
      </div>
    </form>
  );
}
