import type { Connector } from "@newharness/protocol";
import { useState } from "react";
import { useFeature, useIsAdministrator } from "../state/server-info.ts";
import { strings } from "../strings.ts";
import { SelectField, Switch } from "../ui/field.tsx";

const words = strings.connectors;
type Scope = Connector["scope"];
export type Sharing = { scope: Scope; sharedCredential: boolean };

/** Which kinds of connector this person may add. Empty when they may add none. */
export function useScopes(): Scope[] {
  const administrator = useIsAdministrator();
  const personal = useFeature("personal-connectors");
  return [...(administrator ? (["shared"] as const) : []), ...(personal ? (["personal"] as const) : [])];
}

export function useSharing(connector: Connector | null): [Sharing, (change: Partial<Sharing>) => void] {
  const scopes = useScopes();
  const [sharing, setSharing] = useState<Sharing>({ scope: connector?.scope ?? scopes[0] ?? "personal", sharedCredential: connector?.sharedCredential ?? false });
  return [sharing, (change) => setSharing((previous) => ({ ...previous, ...change }))];
}

/** Who can use a connector, and for a shared one whose credential it uses. */
export function SharingFields({ sharing, onChange, fixed = false }: { sharing: Sharing; onChange: (change: Partial<Sharing>) => void; fixed?: boolean }) {
  const scopes = useScopes();
  return (
    <>
      {!fixed && scopes.length > 1 && (
        <SelectField label={words.scope} value={sharing.scope} onChange={(value) => onChange({ scope: value as Scope })}>
          <option value="shared">{words.scopeShared}</option>
          <option value="personal">{words.scopePersonal}</option>
        </SelectField>
      )}
      {sharing.scope === "shared" && <Switch label={words.credential} help={words.credentialHelp} needsServer={false} checked={sharing.sharedCredential} onChange={(sharedCredential) => onChange({ sharedCredential })} />}
    </>
  );
}
