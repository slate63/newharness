import type { NoticeDevice, NoticeKind, Params, Result } from "@newharness/protocol";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Part } from "../settings/part.tsx";
import { attempt, call, explain } from "../state/calls.ts";
import { loadNoticeDevices, noticeDevices } from "../state/notice-devices.ts";
import { pushBlock, switchOffPush } from "../state/push.ts";
import { serverInfo } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog, Dialog } from "../ui/dialog.tsx";
import { SelectField, TextField } from "../ui/field.tsx";
import { formatWhen } from "../ui/format.ts";
import { ActionButton, Badge, Loading, Notice } from "../ui/parts.tsx";
import { AddDevice, LevelChoice, TopicDialog } from "./add-device.tsx";

const words = strings.notices.devices;
/** The kinds of news that this version tells. The others stay with the device as they are. */
const news = Object.keys(words.news) as (keyof typeof words.news)[];
type Topic = { server: string; topic: string };

export function NoticeDevices() {
  const found = useStore(noticeDevices);
  const [problem, setProblem] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [topic, setTopic] = useState<Topic | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const load = useCallback((): void => void loadNoticeDevices().then(() => setProblem(null), (error: unknown) => setProblem(explain(error))), []);
  useEffect(load, [load]);
  return (
    <Part title={words.title} help={words.lead} action={<Button ref={addButton} small icon="plus" needsServer onClick={() => setAdding(true)}>{words.add}</Button>}>
      {problem && <Notice tone="error" action={<Button small onClick={load}>{strings.retry}</Button>}>{problem}</Notice>}
      {!found && !problem && <Loading />}
      {found?.devices.length === 0 && <p className="empty">{words.none}</p>}
      <ul className="rows">{found?.devices.map((device) => <DeviceRow key={device.id} device={device} onRemoved={() => addButton.current?.focus()} />)}</ul>
      {adding && <AddDevice blocked={found ? pushBlock(found) : strings.loading} onClose={() => setAdding(false)} onAdded={(made) => { setAdding(false); setTopic(made); void attempt(loadNoticeDevices); }} />}
      {topic && <TopicDialog {...topic} onClose={() => setTopic(null)} />}
    </Part>
  );
}

/** What a test found, for as long as nothing else was sent since. */
type Outcome = Result<"notices.test"> & { lastOkAt: string | null };

function DeviceRow({ device, onRemoved }: { device: NoticeDevice; onRemoved: () => void }) {
  const { id, here, name, kind, address, text, quiet, paused, lastOkAt, problem } = device;
  const offline = useStore(serverInfo, ({ info }) => info?.offline ?? false);
  const [open, setOpen] = useState<"change" | "remove" | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const test = (): Promise<unknown> => attempt(async () => {
    setOutcome(null);
    const result = await call("notices.test", { id });
    // What the device itself shows is asked for first, so that an old problem does not stand beside a new success.
    await loadNoticeDevices();
    setOutcome({ ...result, lastOkAt: noticeDevices.get()?.devices.find((each) => each.id === id)?.lastOkAt ?? null });
  });
  const remove = async (): Promise<void> => {
    setOpen(null);
    await attempt(async () => {
      if (here) await switchOffPush(); else await call("notices.removeDevice", { id });
      await loadNoticeDevices();
      // The button that had the focus goes away with the device.
      onRemoved();
    });
  };
  const fresh = outcome?.lastOkAt === lastOkAt ? outcome : null;
  const problems = [...new Set([problem, fresh?.problem, paused ? words.pausedHelp : ""])].filter(Boolean);
  return (
    <li className="row-card notice-device">
      <div className="row-main">
        <p className="download-name">{name} {paused && <Badge tone="warn">{words.paused}</Badge>}</p>
        <p className="facts"><span>{kind === "push" && !here ? words.otherBrowser : words.kinds[kind]}</span><span>{address}</span><span>{lastOkAt ? words.last(formatWhen(lastOkAt)) : words.never}</span></p>
        <p className="facts"><span>{words.says[text]}</span>{quiet && <span>{words.quiet(quiet.from, quiet.to)}</span>}</p>
        <div className="notice-said" role="status">
          {offline ? <p className="help">{words.offline}</p> : problems.length > 0 ? problems.map((each) => <p key={each} className="problem">{each}</p>) : fresh?.sent && <p className="help">{words.sent}</p>}
        </div>
      </div>
      <div className="row-actions">
        <ActionButton small busyLabel={words.testing} blocked={offline ? words.offline : null} aria-label={words.testLabel(name)} action={test}>{words.test}</ActionButton>
        <Button small needsServer aria-label={words.changeLabel(name)} onClick={() => setOpen("change")}>{words.change}</Button>
        <Button small needsServer aria-label={words.removeLabel(name)} onClick={() => setOpen("remove")}>{strings.remove}</Button>
      </div>
      {open === "change" && <ChangeDevice device={device} onClose={() => setOpen(null)} />}
      {open === "remove" && <ConfirmDialog danger title={words.removeTitle(name)} text={words.removeText} action={strings.remove} onClose={() => setOpen(null)} onConfirm={() => void remove()} />}
    </li>
  );
}

const zones = (chosen: string): string[] => [...new Set([chosen, ...Intl.supportedValuesOf("timeZone")])].toSorted();
const hereZone = (): string => new Intl.DateTimeFormat().resolvedOptions().timeZone;

function ChangeDevice({ device, onClose }: { device: NoticeDevice; onClose: () => void }) {
  // The server tells only administrators about itself.
  const role = useStore(serverInfo).info?.user.role;
  const [name, setName] = useState(device.name);
  const [text, setText] = useState(device.text);
  const [kinds, setKinds] = useState<NoticeKind[]>(device.kinds);
  const [isQuiet, setIsQuiet] = useState(device.quiet !== null);
  const [quiet, setQuiet] = useState(device.quiet ?? { from: "22:00", to: "07:00", timeZone: hereZone() });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const times = !isQuiet ? null : !quiet.from || !quiet.to ? words.needsTimes : quiet.from === quiet.to ? words.sameTimes : null;
  const missing = !name.trim() ? strings.notices.add.problems.name : times;
  const save = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const change: Params<"notices.updateDevice"> = { id: device.id, name: name.trim(), kinds, text, quiet: isQuiet ? quiet : null };
    const saved = await attempt(async () => { await call("notices.updateDevice", change); await loadNoticeDevices(); return true; }, setProblem);
    setBusy(false);
    if (saved) onClose();
  };
  return (
    <Dialog title={words.changeLabel(device.name)} onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); if (!busy && !missing) void save(); }}>
        <TextField label={strings.notices.add.name} value={name} maxLength={100} autoComplete="off" onChange={setName} />
        <LevelChoice value={text} onChange={setText} />
        <fieldset className="choices">
          <legend>{words.tells}</legend>
          {news.filter((kind) => kind !== "server" || role === "administrator").map((kind) => (
            <label key={kind} className="radio"><input type="checkbox" checked={kinds.includes(kind)} onChange={(event) => setKinds((now) => (event.target.checked ? [...now, kind] : now.filter((each) => each !== kind)))} /><span>{words.news[kind]}</span></label>
          ))}
        </fieldset>
        <Quiet on={isQuiet} onSwitch={setIsQuiet} quiet={quiet} onChange={setQuiet} problem={times} />
        {problem && <Notice tone="error">{problem}</Notice>}
        <div className="dialog-actions">
          <Button onClick={onClose}>{strings.cancel}</Button>
          <Button type="submit" look="primary" needsServer blocked={busy ? strings.saving : missing}>{strings.save}</Button>
        </div>
      </form>
    </Dialog>
  );
}

type QuietTimes = NonNullable<NoticeDevice["quiet"]>;
function Quiet({ on, onSwitch, quiet, onChange, problem }: { on: boolean; onSwitch: (on: boolean) => void; quiet: QuietTimes; onChange: (quiet: QuietTimes) => void; problem: string | null }) {
  const id = useId();
  return (
    <div className="notice-quiet">
      <label className="radio"><input type="checkbox" checked={on} aria-describedby={id} onChange={(event) => onSwitch(event.target.checked)} />{words.quietHours}</label>
      <p className="help" id={id}>{words.quietHelp}</p>
      {on && (
        <>
          <div className="notice-times">
            <TextField label={words.from} type="time" value={quiet.from} onChange={(from) => onChange({ ...quiet, from })} />
            <TextField label={words.to} type="time" value={quiet.to} onChange={(to) => onChange({ ...quiet, to })} />
          </div>
          {problem && <p className="problem" role="status">{problem}</p>}
          <SelectField label={words.zone} value={quiet.timeZone} onChange={(timeZone) => onChange({ ...quiet, timeZone })}>{zones(quiet.timeZone).map((zone) => <option key={zone}>{zone}</option>)}</SelectField>
        </>
      )}
    </div>
  );
}
