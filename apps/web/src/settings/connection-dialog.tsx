import type { Connection, ConnectionKind, Params } from "@newharness/protocol";
import { useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { putConnection } from "../state/models.ts";
import { useFeature, useIsAdministrator } from "../state/server-info.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { SelectField, Switch, TextField } from "../ui/field.tsx";
import { Notice } from "../ui/parts.tsx";
import { customChange, hasCustom, readCustom, writeCustom, type CustomText } from "./custom.ts";
import { CustomSettings } from "./custom-settings.tsx";

const words = strings.connectionForm;
const usualAddress: Record<ConnectionKind, string> = {
  bundled: "", llamacpp: "http://host.docker.internal:8081", ollama: "http://host.docker.internal:11434", lmstudio: "http://host.docker.internal:1234", vllm: "http://host.docker.internal:8000", openai: "http://host.docker.internal:8081", anthropic: "http://host.docker.internal:8081",
};
const kinds: ConnectionKind[] = ["ollama", "lmstudio", "llamacpp", "vllm", "openai", "anthropic"];
const hostOf = (address: string): string | null => (URL.canParse(address) && /^https?:/.test(address) ? new URL(address).host || null : null);

/** As the server compares them: a saved key and saved headers belong to the address they were entered for. */
const plainAddress = (address: string): string => address.trim().replace(/\/+$/, "").replace(/\/v1$/, "").toLowerCase();

/** Adds or changes a connection, saying plainly which machine will receive the text. Saving also asks it for its models. */
export function ConnectionDialog({ connection, onClose, onSaved }: { connection: Connection | null; onClose: () => void; onSaved?: (connection: Connection) => void }) {
  const administrator = useIsAdministrator();
  const personal = useFeature("personal-connections");
  const [kind, setKind] = useState<ConnectionKind>(connection?.kind ?? "ollama");
  const [name, setName] = useState(connection?.name ?? strings.models.kinds.ollama);
  const [address, setAddress] = useState(connection?.address ?? usualAddress.ollama);
  const [key, setKey] = useState("");
  const [scope, setScope] = useState<Connection["scope"]>(connection?.scope ?? (administrator ? "shared" : "personal"));
  const [memory, setMemory] = useState(connection?.machineMemoryBytes ? String(connection.machineMemoryBytes / 1e9) : "");
  const [allowPrivate, setAllowPrivate] = useState(false);
  const [enabled, setEnabled] = useState(connection?.enabled ?? true);
  // The connection may be changed elsewhere while this is open; what counts as a change is measured from here.
  const [savedCustom] = useState(connection?.custom);
  const [custom, setCustom] = useState<CustomText>(() => writeCustom(savedCustom));
  const [busy, setBusy] = useState(false);
  const bundled = kind === "bundled";
  const host = hostOf(address.trim());
  const moved = connection !== null && !bundled && plainAddress(address) !== plainAddress(connection.address);
  const { problems } = readCustom(custom);

  const changeKind = (next: ConnectionKind): void => {
    // Keep what the user typed; replace only what this form suggested.
    if (name === "" || name === strings.models.kinds[kind]) setName(strings.models.kinds[next]);
    if (address === "" || address === usualAddress[kind]) setAddress(usualAddress[next]);
    setKind(next);
  };
  const save = async (): Promise<void> => {
    setBusy(true);
    const bytes = Number(memory.replace(",", ".")) * 1e9;
    const params: Params<"models.saveConnection"> = {
      ...(connection && { id: connection.id }), name: name.trim(), kind, address: bundled ? "" : address.trim(), scope, enabled,
      ...(key && { key }), machineMemoryBytes: bytes > 0 ? bytes : null, ...(administrator && allowPrivate && { allowPrivate }),
      ...(!bundled && customChange(custom, savedCustom)),
    };
    const saved = await attempt(() => call("models.saveConnection", params));
    if (saved) {
      putConnection(saved);
      const tested = enabled ? await attempt(() => call("models.refresh", { id: saved.id })) : saved;
      if (tested) {
        putConnection(tested);
        if (tested.enabled) showToast(tested.problem ? "error" : "info", tested.problem ?? strings.models.testOk(tested.models.length));
      }
      onSaved?.(tested ?? saved);
      onClose();
    }
    setBusy(false);
  };

  const missing = !name.trim() ? strings.passwords.required : bundled ? null : !host ? words.badAddress : (Object.values(problems)[0] ?? null);
  return (
    <Dialog title={connection ? words.editTitle : words.addTitle} onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); if (!missing && !busy) void save(); }}>
        {!bundled && <SelectField label={words.kind} value={kind} help={kind === "openai" || kind === "anthropic" ? words.formatHelp : undefined} onChange={(value) => changeKind(value as ConnectionKind)}>{kinds.map((each) => <option key={each} value={each}>{strings.models.kinds[each]}</option>)}</SelectField>}
        <TextField label={words.name} value={name} onChange={setName} maxLength={80} />
        {!bundled && (
          <>
            <TextField label={words.address} type="url" value={address} onChange={setAddress} maxLength={500} spellCheck={false} help={words.addressHelp} problem={address && !host ? words.badAddress : null} />
            <Notice tone={host ? "warn" : "info"} icon="network">{host ? words.statement(host) : words.statementEmpty}</Notice>
            <TextField label={words.key} type="password" autoComplete="off" value={key} onChange={setKey} maxLength={500} help={connection?.hasKey ? (moved ? words.keyMoved : words.keyKept) : words.keyHelp} />
          </>
        )}
        {bundled && <Notice>{words.statementBundled}</Notice>}
        {administrator && personal && !bundled && (
          <SelectField label={words.scope} value={scope} onChange={(value) => setScope(value as Connection["scope"])}>
            <option value="shared">{words.scopeShared}</option>
            <option value="personal">{words.scopePersonal}</option>
          </SelectField>
        )}
        {kind === "llamacpp" && <TextField label={words.memory} inputMode="decimal" value={memory} onChange={setMemory} help={words.memoryHelp} />}
        {administrator && !bundled && <Switch label={words.allowPrivate} help={words.allowPrivateHelp} checked={allowPrivate} onChange={setAllowPrivate} />}
        {!bundled && <CustomSettings text={custom} problems={problems} savedHeaders={moved ? [] : (connection?.headerNames ?? [])} startOpen={hasCustom(connection)} onChange={(change) => setCustom((all) => ({ ...all, ...change }))} />}
        {connection && <Switch label={words.enabled} checked={enabled} onChange={setEnabled} />}
        <div className="dialog-actions">
          <Button onClick={onClose}>{strings.cancel}</Button>
          <Button type="submit" look="primary" needsServer blocked={busy ? strings.models.testing : missing}>{busy ? strings.models.testing : words.submit}</Button>
        </div>
      </form>
    </Dialog>
  );
}
