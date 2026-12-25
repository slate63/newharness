import type { Result } from "@newharness/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { attempt, call, explain } from "../state/calls.ts";
import { computers, loadComputers } from "../state/devices.ts";
import { serverInfo, useIsAdministrator } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { useAttemptHere } from "../ui/attempt-here.tsx";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog, Dialog } from "../ui/dialog.tsx";
import { Switch, TextField } from "../ui/field.tsx";
import { formatWhen } from "../ui/format.ts";
import { ActionButton, Badge, CopyButton, Loading, Notice } from "../ui/parts.tsx";
import { Part } from "./part.tsx";
import "../styles/computers.css";

const words = strings.devices;
type Computer = Result<"devices.list">[number];
type Invitation = Result<"devices.pair"> & { /** Those that were there before it was made. */ before: ReadonlySet<string> };

/** The computers that were added to this server, and adding one. */
export function ComputerSettings() {
  const list = useStore(computers);
  const mayAdd = useStore(serverInfo, ({ info }) => info?.mayAddComputers ?? false);
  const [problem, setProblem] = useState<string | null>(null);
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const rows = useRef<HTMLUListElement>(null);
  const load = useCallback(() => { loadComputers().then(() => setProblem(null), (error: unknown) => setProblem(explain(error))); }, []);
  useEffect(load, [load]);
  const add = (): Promise<unknown> => attempt(async () => {
    const before = new Set((await call("devices.list", {})).map(({ id }) => id));
    setInvitation({ ...(await call("devices.pair", { kind: "runner" })), before });
  });
  return (
    <>
      <Part title={words.title} help={words.lead} action={mayAdd && <ActionButton small icon="plus" action={add}>{words.add}</ActionButton>}>
        {problem && <Notice tone="error" action={<Button small onClick={load}>{strings.retry}</Button>}>{problem}</Notice>}
        {!list && !problem && <Loading />}
        {list?.length === 0 && <p className="empty">{words.none}{!mayAdd && ` ${words.notYours}`}</p>}
        {/* The button that had the focus goes away with the computer. */}
        <ul ref={rows} tabIndex={-1} aria-label={words.title} className="rows">{list?.map((computer) => <ComputerRow key={computer.id} computer={computer} onRemoved={() => rows.current?.focus()} />)}</ul>
        <p className="help">{words.whoReads}</p>
        {mayAdd && <p className="help">{words.mounts}</p>}
      </Part>
      {invitation && <AddDialog invitation={invitation} onClose={() => setInvitation(null)} />}
    </>
  );
}

function ComputerRow({ computer: { id, name, kind, online, lastSeenAt, appVersion, abilities, keyWords, shared, mine, problem }, onRemoved }: { computer: Computer; onRemoved: () => void }) {
  const administrator = useIsAdministrator();
  const [asking, setAsking] = useState<"name" | "remove" | null>(null);
  const share = (on: boolean): Promise<unknown> => attempt(async () => { await call("devices.update", { id, shared: on }); await loadComputers(); });
  const remove = (): void => {
    setAsking(null);
    void attempt(async () => {
      await call("devices.remove", { id });
      await loadComputers();
      showToast("info", words.removed(name));
      onRemoved();
    });
  };
  return (
    <li className="row-card computer">
      <div className="row-main">
        <h3 className="download-name">{name} {shared && !mine && <Badge>{words.fromOthers}</Badge>}</h3>
        <p className="facts">
          <span>{online ? words.connected(words.kinds[kind]) : words.away(words.kinds[kind], formatWhen(lastSeenAt))}</span>
          {appVersion && <span>{words.version(appVersion)}</span>}
          {appVersion && <span>{abilities.length ? words.runs(abilities.map((each) => words.abilities[each]).join(", ")) : words.runsNothing}</span>}
        </p>
        <p className="computer-words"><span>{words.words}:</span> {keyWords}</p>
        <div role="status">{problem && <p className="problem">{problem}</p>}</div>
      </div>
      {mine && (
        <div className="row-actions">
          <Button small needsServer aria-label={words.renameLabel(name)} onClick={() => setAsking("name")}>{words.rename}</Button>
          <Button small needsServer aria-label={words.removeLabel(name)} onClick={() => setAsking("remove")}>{strings.remove}</Button>
        </div>
      )}
      {/* Whoever is no administrator any more can still close what they opened. */}
      {mine && (administrator || shared) && <Switch label={words.everyone} help={shared ? words.everyoneHelp : words.everyoneOff} checked={shared} onChange={share} />}
      {asking === "name" && <NameDialog id={id} name={name} onClose={() => setAsking(null)} />}
      {asking === "remove" && <ConfirmDialog danger title={words.removeTitle(name)} text={words.removeText} action={strings.remove} onClose={() => setAsking(null)} onConfirm={remove} />}
    </li>
  );
}

function NameDialog({ id, name, onClose }: { id: string; name: string; onClose: () => void }) {
  const [text, setText] = useState(name);
  const [problem, attemptHere] = useAttemptHere();
  const save = async (): Promise<void> => {
    const saved = await attemptHere(async () => { await call("devices.update", { id, name: text }); await loadComputers(); return true; });
    if (saved) onClose();
  };
  return (
    <Dialog title={words.renameTitle(name)} onClose={onClose} unsaved={text.trim() !== name}>
      <form onSubmit={(event) => { event.preventDefault(); if (text.trim()) void save(); }}>
        <TextField autoFocus label={words.name} maxLength={60} value={text} onChange={setText} />
        {problem}
        <div className="dialog-actions"><Button onClick={onClose}>{strings.cancel}</Button><Button type="submit" look="primary" needsServer blocked={text.trim() ? null : words.name}>{strings.save}</Button></div>
      </form>
    </Dialog>
  );
}

/** Whether an address leads to whatever machine it is opened on. */
const isOwnMachine = (address: string): boolean => /^(localhost|.+\.localhost|127(\.\d+){3}|\[::1\])$/.test(URL.parse(address)?.hostname ?? "");

/** The command for the other computer. It stays open until that computer is there, so that its words can be compared. */
function AddDialog({ invitation: { command, address, before }, onClose }: { invitation: Invitation; onClose: () => void }) {
  const joined = useStore(computers, (list) => list?.find(({ id, mine, online }) => mine && online && !before.has(id)));
  return (
    <Dialog wide title={words.add} onClose={onClose}>
      {!joined && (
        <>
          <p>{words.addText}</p>
          <div className="secret computer-command"><span className="card-label">{words.command}</span><code>{command}</code><CopyButton iconOnly small text={command} label={words.copyCommand} data-autofocus /></div>
          <p className="help">{words.valid} {words.patience}</p>
          <p className="help">{words.armor("--security-opt apparmor=newharness")}</p>
          <p className="help">{words.keepSecret}</p>
          {isOwnMachine(address) ? <Notice tone="warn">{words.onlyHere(address)}</Notice> : <p className="help">{words.reaches(address)}</p>}
          <p className="help">{words.mounts}</p>
        </>
      )}
      <div role="status">{joined ? <Notice icon="check"><strong>{words.joined(joined.name)}</strong> {words.joinedWords(joined.keyWords)}</Notice> : <Loading label={words.waiting} />}</div>
      <div className="dialog-actions"><Button look={joined ? "primary" : undefined} onClick={onClose}>{strings.close}</Button></div>
    </Dialog>
  );
}
