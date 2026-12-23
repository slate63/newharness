import type { WorkspaceServer } from "@newharness/protocol";
import { useState } from "react";
import { SecretField } from "../connectors/named-values.tsx";
import { RequestError } from "../protocol-client.ts";
import { attempt, call } from "../state/calls.ts";
import { connectors, putConnector } from "../state/connectors.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { TextField } from "../ui/field.tsx";
import { ActionButton } from "../ui/parts.tsx";
import { nameOf, ServerFacts } from "./server-facts.tsx";
import { answersOf, fieldsOf, isNeeded, type ServerField, type Typed } from "./server-values.ts";

const words = strings.files.servers;

/** Shows once more all that is agreed to, and takes the values it wants. `server` is what was on screen: if the file says something else by now, nothing is added. */
export function AddServerDialog({ workspaceId, server, onClose, onChanged }: { workspaceId: string; server: WorkspaceServer; onClose: () => void; onChanged: () => void }) {
  const { key, hash, draft, connectorId } = server;
  const [fields] = useState(() => (draft ? fieldsOf(draft, connectors.get().list?.find((each) => each.id === connectorId)) : []));
  const [typed, setTyped] = useState<Typed>(new Map());
  const [replacing, setReplacing] = useState<string[]>([]);
  const missing = fields.find((field) => isNeeded(field, typed));
  const add = (): Promise<unknown> => attempt(async () => {
    try { putConnector(await call("workspaces.addServer", { id: workspaceId, key, hash, values: answersOf(fields, typed) })); } catch (error) {
      // What is on screen is out of date, so it is not offered a second time.
      if (error instanceof RequestError && error.code === "conflict") { onClose(); onChanged(); }
      throw error;
    }
    onClose();
    onChanged();
  });
  const helpOf = ({ secret, required, initial }: ServerField): string | undefined => {
    if (required) return undefined;
    if (secret) return connectorId ? words.secretAgain : words.secretFromFile;
    if (initial) return words.fromFile;
    return connectorId ? words.emptyKeeps : words.mayBeEmpty;
  };
  return (
    <Dialog title={words.addNamed(nameOf(server))} onClose={onClose}>
      <p>{draft?.transport.type === "program" ? words.program : words.remote}</p>
      <div className="server-facts"><ServerFacts server={server} /></div>
      {fields.map((field) => {
        const { name, title, secret, initial } = field;
        const shared = { label: title, help: helpOf(field), value: typed.get(name) ?? initial, onChange: (value: string) => setTyped((all) => new Map(all).set(name, value)) };
        const isSaved = field.kept && !replacing.includes(name);
        return secret || isSaved ? <SecretField key={name} {...shared} saved={isSaved} onReplace={() => setReplacing([...replacing, name])} /> : <TextField key={name} {...shared} spellCheck={false} autoCapitalize="none" autoComplete="off" maxLength={20_000} />;
      })}
      {fields.some(({ secret }) => secret) && <p className="help">{strings.connectors.secretHelp}</p>}
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" blocked={missing ? words.needed(missing.title) : null} action={add}>{words.add}</ActionButton>
      </div>
    </Dialog>
  );
}
