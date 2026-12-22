import type { Connector } from "@newharness/protocol";
import { useState } from "react";
import { call } from "../state/calls.ts";
import { putConnector } from "../state/connectors.ts";
import { strings } from "../strings.ts";
import { useAttemptHere } from "../ui/attempt-here.tsx";
import { Button } from "../ui/button.tsx";
import { TextArea, TextField } from "../ui/field.tsx";
import { emptyForm, formOf, type AddedConnector, isWebAddress, nameIsValid, readForm, type ConnectorForm } from "./form.ts";
import { NamedValues } from "./named-values.tsx";
import { SharingFields, useSharing } from "./scope.tsx";

const words = strings.connectors;

/** Fills in one connector by hand, new or saved before. */
export function DefinitionForm({ type, connector = null, onClose, onSaved }: { type: ConnectorForm["type"]; connector?: AddedConnector | null; onClose: () => void; onSaved: (connector: Connector) => void }) {
  const [form, setForm] = useState<ConnectorForm>(() => (connector ? formOf(connector.name, connector.transport) : emptyForm(type)));
  const [sharing, setSharing] = useSharing(connector);
  const [busy, setBusy] = useState(false);
  const [problem, attempt] = useAttemptHere();
  const change = (next: Partial<ConnectorForm>): void => setForm((previous) => ({ ...previous, ...next }));
  const badName = form.name !== "" && !nameIsValid(form.name.trim());
  const badUrl = type === "remote" && !isWebAddress(form.url.trim());
  const reason = busy ? strings.saving : badName ? words.nameProblem : !form.name.trim() || (type === "program" && !form.command.trim()) ? strings.passwords.required : badUrl ? words.badUrl : null;
  const save = async (): Promise<void> => {
    setBusy(true);
    const { transport, values } = readForm(form);
    const saved = await attempt(() => call("connectors.save", {
      ...(connector && { id: connector.id }), name: form.name.trim(), scope: sharing.scope, transport, ...(sharing.scope === "shared" && { sharedCredential: sharing.sharedCredential }), ...(Object.keys(values).length > 0 && { values }),
    }));
    setBusy(false);
    if (!saved) return;
    putConnector(saved);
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
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <Button type="submit" look="primary" needsServer blocked={reason}>{strings.save}</Button>
      </div>
    </form>
  );
}
