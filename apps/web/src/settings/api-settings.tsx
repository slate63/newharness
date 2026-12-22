import type { ApiKey, KeyAccess, Result } from "@newharness/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { attempt, call, explain } from "../state/calls.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog, Dialog } from "../ui/dialog.tsx";
import { SelectField, TextField } from "../ui/field.tsx";
import { formatFull, formatWhen } from "../ui/format.ts";
import { Badge, CopyButton, Loading, Notice } from "../ui/parts.tsx";
import { Part } from "./part.tsx";

const words = strings.api;
const description = "/api/v1/openapi.json";
/** A key stands in the example only as a name, so the line can be shared as it is. */
const example = (): string => `curl ${location.origin}/api/v1/projects.list \\\n  -H "Authorization: Bearer $NEWHARNESS_KEY" \\\n  -d '{}'`;

/** The end of the chosen day, where the person is. */
const endOfDay = (day: string): string | null => {
  const end = new Date(`${day}T23:59:59`);
  return Number.isNaN(end.getTime()) ? null : end.toISOString();
};

const isPast = (iso: string): boolean => Date.parse(iso) <= Date.now();

export function ApiSettings() {
  const [state, setState] = useState<{ keys: ApiKey[] | null; problem: string | null }>({ keys: null, problem: null });
  const [making, setMaking] = useState(false);
  const [made, setMade] = useState<Result<"apiKeys.create"> | null>(null);
  const makeButton = useRef<HTMLButtonElement>(null);
  const load = useCallback(() => {
    call("apiKeys.list", {}).then((keys) => setState({ keys, problem: null }), (error: unknown) => setState({ keys: null, problem: explain(error) }));
  }, []);
  useEffect(load, [load]);
  return (
    <>
      <Part title={words.keys} help={words.keysHelp} action={<Button ref={makeButton} small icon="plus" needsServer onClick={() => setMaking(true)}>{words.make}</Button>}>
        {state.problem && <Notice tone="error" action={<Button small onClick={load}>{strings.retry}</Button>}>{state.problem}</Notice>}
        {!state.keys && !state.problem && <Loading />}
        {state.keys?.length === 0 && <p className="empty">{words.none}</p>}
        <ul className="rows">{state.keys?.map((key) => <KeyRow key={key.id} apiKey={key} onChanged={load} onRemoved={() => makeButton.current?.focus()} />)}</ul>
      </Part>
      <Part title={words.use} help={words.useHelp} action={<CopyButton text={example()} label={words.copyExample} />}>
        <pre className="subject api-example" tabIndex={0} aria-label={words.example}><code>{example()}</code></pre>
        <p className="help">{words.describedBefore}<a href={description} target="_blank" rel="noreferrer">{words.described}</a>{words.describedAfter}</p>
      </Part>
      {making && <MakeKeyDialog onClose={() => setMaking(false)} onMade={(key) => { setMaking(false); setMade(key); load(); }} />}
      {made && <NewKeyDialog apiKey={made} onClose={() => setMade(null)} />}
    </>
  );
}

function KeyRow({ apiKey: { id, name, access, start, createdAt, lastUsedAt, expiresAt }, onChanged, onRemoved }: { apiKey: ApiKey; onChanged: () => void; onRemoved: () => void }) {
  const [asking, setAsking] = useState(false);
  const expired = expiresAt !== null && isPast(expiresAt);
  const remove = async (): Promise<void> => {
    setAsking(false);
    await attempt(async () => {
      await call("apiKeys.remove", { id });
      showToast("info", words.removed(name));
      // The button that had the focus goes away with the key.
      onRemoved();
    });
    onChanged();
  };
  return (
    <li className="row-card">
      <div className="row-main">
        <p className="download-name">{name} <Badge>{words.access[access]}</Badge> {expired && <Badge tone="danger">{words.expired}</Badge>}</p>
        <p className="facts">
          <span className="mono">{start}…</span><span>{words.created(formatWhen(createdAt))}</span><span>{lastUsedAt ? words.lastUsed(formatWhen(lastUsedAt)) : words.neverUsed}</span>
          <span>{expiresAt ? (expired ? words.endedOn : words.endsOn)(formatFull(expiresAt)) : words.noEnd}</span>
        </p>
      </div>
      <Button small needsServer aria-label={words.removeLabel(name)} onClick={() => setAsking(true)}>{strings.remove}</Button>
      {asking && <ConfirmDialog danger title={words.removeTitle(name)} text={words.removeText} action={words.remove} onClose={() => setAsking(false)} onConfirm={() => void remove()} />}
    </li>
  );
}

function MakeKeyDialog({ onClose, onMade }: { onClose: () => void; onMade: (key: Result<"apiKeys.create">) => void }) {
  const [name, setName] = useState("");
  const [access, setAccess] = useState<KeyAccess>("read");
  const [day, setDay] = useState("");
  const expiresAt = day ? endOfDay(day) : null;
  const past = day !== "" && (expiresAt === null || isPast(expiresAt));
  const [busy, setBusy] = useState(false);
  const blocked = busy ? strings.loading : !name.trim() ? words.needsName : past ? words.endPast : null;
  const make = async (): Promise<void> => {
    setBusy(true);
    await attempt(async () => onMade(await call("apiKeys.create", { name: name.trim(), access, expiresAt })));
    setBusy(false);
  };
  return (
    <Dialog title={words.make} onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); if (!blocked) void make(); }}>
        <TextField label={words.name} help={words.nameHelp} value={name} onChange={setName} maxLength={80} autoComplete="off" autoFocus />
        <SelectField label={words.may} help={words.accessHelp[access]} value={access} onChange={(value) => setAccess(value as KeyAccess)}>
          <option value="read">{words.access.read}</option>
          <option value="change">{words.access.change}</option>
        </SelectField>
        <TextField label={words.end} help={words.endHelp} type="date" value={day} onChange={setDay} problem={past ? words.endPast : null} />
        <div className="dialog-actions">
          <Button onClick={onClose}>{strings.cancel}</Button>
          <Button type="submit" look="primary" needsServer blocked={blocked}>{words.make}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** The server keeps only a hash, so this is the one time the key can be read. */
function NewKeyDialog({ apiKey: { key, name }, onClose }: { apiKey: Result<"apiKeys.create">; onClose: () => void }) {
  return (
    <Dialog title={words.madeTitle(name)} onClose={onClose}>
      <p>{words.madeText}</p>
      <div className="secret"><span className="card-label">{words.key}</span><code>{key}</code><CopyButton iconOnly small text={key} label={words.copyKey} data-autofocus /></div>
      <Notice tone="warn">{words.shownOnce}</Notice>
      <div className="dialog-actions"><Button look="primary" onClick={onClose}>{words.haveIt}</Button></div>
    </Dialog>
  );
}
