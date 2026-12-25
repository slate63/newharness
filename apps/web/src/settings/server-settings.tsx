import type { Params, ServerInfo, ServerSettings, UpdateState } from "@newharness/protocol";
import { useCallback, useEffect, useState } from "react";
import { saveTicket, useHostBlock } from "../host.ts";
import { attempt, call, explain } from "../state/calls.ts";
import { refreshInfo } from "../state/info.ts";
import { serverInfo } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { webStatus } from "../state/web.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { useDraft } from "../ui/draft.ts";
import { SelectField, Switch, TextArea, TextField } from "../ui/field.tsx";
import { ActionButton, Loading, Notice } from "../ui/parts.tsx";
import { FoldersPart } from "./offered-folders.tsx";
import { Part } from "./part.tsx";
import { RegistryPart } from "./registry-settings.tsx";
import { WebPart } from "./web-settings.tsx";

const words = strings.server;
const devices = strings.devices.who;
type Update = (change: Params<"server.updateSettings">) => Promise<unknown>;

export function ServerSettingsScreen() {
  const info = useStore(serverInfo, (state) => state.info);
  // A search server at a private address joins the list of allowed ones.
  const web = useStore(webStatus);
  const [settings, setSettings] = useState<ServerSettings | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const noSaving = useHostBlock("save-file");
  // Asked again when the server says something changed, so that an old value is not written back from here.
  useEffect(() => {
    let wanted = true;
    call("server.settings", {}).then((found) => { if (wanted) { setSettings(found); setProblem(null); } }, (error: unknown) => { if (wanted) setProblem(explain(error)); });
    return () => { wanted = false; };
  }, [info, web]);
  const update: Update = (change) => attempt(async () => {
    setSettings(await call("server.updateSettings", change));
    // The built-in shell is where commands run for everybody. Requiring a second factor may apply to the person who just switched it on.
    if (change.requireSecondFactor !== undefined || change.builtInEngine !== undefined) await refreshInfo();
  });

  if (problem && !settings) return <Notice tone="error">{problem}</Notice>;
  if (!settings || !info) return <Loading />;
  return (
    <>
      <Part plain title={words.offline}><Switch label={words.offline} help={words.offlineHelp} checked={settings.offline} onChange={(offline) => update({ offline })} /></Part>
      {info.features.includes("update-check") ? <Part title={words.updates}>
        {settings.updateCheck === null ? (
          <Notice action={<span className="row-actions"><ActionButton small action={() => update({ updateCheck: true })}>{strings.yes}</ActionButton><ActionButton small action={() => update({ updateCheck: false })}>{strings.no}</ActionButton></span>}>
            <strong>{words.updatesQuestion}</strong> {words.updatesHelp}
          </Notice>
        ) : <Switch label={words.updates} help={words.updatesHelp} checked={settings.updateCheck} onChange={(updateCheck) => update({ updateCheck })} />}
        <p className="help">{words.version(info.version)}</p>
        {settings.updateCheck && <Newest />}
      </Part> : <Part plain title={words.version(info.version)}><p className="help">{words.version(info.version)}</p></Part>}
      {info.features.includes("web") && <WebPart allowedPrivate={settings.allowedPrivate} />}
      <RegistryPart allowedPrivate={settings.allowedPrivate} />
      <Part plain title={words.second}><Switch label={words.second} help={words.secondHelp} checked={settings.requireSecondFactor} onChange={(requireSecondFactor) => update({ requireSecondFactor })} /></Part>
      <Part plain title={words.addresses}><Lines label={words.addresses} help={words.addressesHelp} saved={settings.allowedPrivate} most={200} onSave={(allowedPrivate) => update({ allowedPrivate })} /></Part>
      <Part plain title={words.hosts}><Lines label={words.hosts} help={words.hostsHelp} saved={settings.hostList} most={500} onSave={(hostList) => update({ hostList })} /></Part>
      <FoldersPart />
      <Part title={strings.shares.server.title}>
        <SelectField label={strings.shares.server.label} help={info.reach ? `${strings.shares.server.help[settings.sharing]} ${strings.shares.reach[info.reach]}` : strings.shares.server.help[settings.sharing]} value={settings.sharing} onChange={(sharing) => void update({ sharing: sharing as ServerSettings["sharing"] })}>
          {Object.entries(strings.shares.server.choices).map(([who, label]) => <option key={who} value={who}>{label}</option>)}
        </SelectField>
      </Part>
      {info.features.includes("devices") && (
        <Part title={devices.title}>
          <SelectField label={devices.label} help={devices.help} value={settings.computers} onChange={(computers) => void update({ computers: computers as ServerSettings["computers"] })}>
            {Object.entries(devices.choices).map(([who, label]) => <option key={who} value={who}>{label}</option>)}
          </SelectField>
        </Part>
      )}
      <Part title={words.limits}><Limits saved={settings.limits} update={update} /></Part>
      <CommandsPart info={info} on={settings.builtInEngine} onSwitch={(builtInEngine) => update({ builtInEngine })} />
      <Part title={strings.storage.disk}><p>{strings.storage.diskText}</p></Part>
      <Part title={words.diagnostics} help={words.diagnosticsHelp}><ActionButton icon="down" blocked={noSaving} action={saveDiagnostics}>{words.diagnosticsSave}</ActionButton></Part>
    </>
  );
}

/** Where commands run: in the sandbox, where the kernel allows it, or else in the built-in shell, which can be switched off. */
function CommandsPart({ info, on, onSwitch }: { info: ServerInfo; on: boolean; onSwitch: (on: boolean) => Promise<unknown> }) {
  const { sandbox, commands } = info;
  if (sandbox.available) return <Part title={words.commands}><Notice tone="info">{words.sandboxOk}</Notice></Part>;
  // It is not offered where it could not work either.
  if (commands?.engine !== "built-in" && on) return <Part title={words.commands}><Notice tone="warn">{words.sandboxBad(commands?.reason || sandbox.reason)}</Notice></Part>;
  return (
    <Part title={words.commands}>
      <Switch label={words.shell} help={words.shellHelp} checked={on} onChange={onSwitch} />
      <p className="help">{words.noSandboxBecause(commands?.engine === "built-in" ? commands.reason : sandbox.reason)}</p>
    </Part>
  );
}

const saveDiagnostics = (): Promise<unknown> => attempt(async () => saveTicket((await call("server.diagnostics", {})).ticket));

/** What the last check found. Straight after switching the check on there is no answer yet, so it waits for one. */
function Newest() {
  const [state, setState] = useState<UpdateState | null>(null);
  const load = useCallback((checkNow: boolean): Promise<unknown> => attempt(async () => {
    let found = await call("server.update", { checkNow });
    setState(found);
    if (found.checkedAt === null && !checkNow) found = await call("server.update", { checkNow: true });
    setState(found);
  }), []);
  useEffect(() => void load(false), [load]);
  if (!state) return null;
  return (
    <>
      {state.problem ? <Notice tone="warn">{state.problem}</Notice> : !state.latest ? <Loading label={words.checking} /> : <Notice tone="info">{state.newer ? words.newer(state.latest) : words.newest}{state.newer && state.notes ? ` ${state.notes}` : ""}</Notice>}
      <ActionButton small action={() => load(true)}>{words.checkNow}</ActionButton>
    </>
  );
}

const readLines = (text: string, most: number): string[] => [...new Set(text.split("\n").map((line) => line.trim()).filter(Boolean))].slice(0, most);

function Lines({ label, help, saved, most, onSave }: { label: string; help: string; saved: string[]; most: number; onSave: (lines: string[]) => Promise<unknown> }) {
  const [text, setText] = useDraft(saved.join("\n"), (draft) => readLines(draft, most).join("\n"));
  const lines = readLines(text, most);
  const changed = lines.join("\n") !== saved.join("\n");
  return (
    <>
      <TextArea label={label} help={help} rows={4} spellCheck={false} className="mono" value={text} onChange={setText} />
      <SaveRow changed={changed} problem={null} onSave={() => onSave(lines)} onReset={() => setText(saved.join("\n"))} />
    </>
  );
}

function SaveRow({ changed, problem, onSave, onReset }: { changed: boolean; problem: string | null; onSave: () => Promise<unknown>; onReset: () => void }) {
  return (
    <div className="part-actions">
      <ActionButton look="primary" blocked={changed ? problem : strings.saved} action={onSave}>{strings.save}</ActionButton>
      {changed && <Button onClick={onReset}>{strings.cancel}</Button>}
      {changed && <span className="help">{strings.settings.unsaved}</span>}
    </div>
  );
}

type LimitName = keyof ServerSettings["limits"];
// Sizes are shown in GB; the rest are plain counts.
const limits: { name: LimitName; label: string; help?: string; min: number; max: number; unit: number }[] = [
  { name: "openChats", label: words.openChats, min: 1, max: 100, unit: 1 }, { name: "runningJobs", label: words.runningJobs, help: strings.jobs.runningHelp, min: 1, max: 50, unit: 1 }, { name: "turns", label: words.turns, min: 1, max: 500, unit: 1 },
  { name: "minutes", label: words.minutes, min: 1, max: 10_000, unit: 1 }, { name: "workspaceBytes", label: words.workspace, min: 0.001, max: 10_000, unit: 1e9 }, { name: "personBytes", label: words.person, min: 0.001, max: 100_000, unit: 1e9 },
];

function Limits({ saved, update }: { saved: ServerSettings["limits"]; update: Update }) {
  const initial = (): Record<string, string> => Object.fromEntries(limits.map(({ name, unit }) => [name, String(saved[name] / unit)]));
  const [values, setValues] = useDraft(initial());
  const problemWith = ({ name, min, max, unit }: (typeof limits)[number]): string | null => {
    const value = Number(values[name]);
    return values[name]?.trim() && value >= min && value <= max && (unit > 1 || Number.isInteger(value)) ? null : words.number(String(min), String(max));
  };
  const problem = limits.map(problemWith).find(Boolean) ?? null;
  const changed = limits.some(({ name, unit }) => Number(values[name]) !== saved[name] / unit);
  const next = Object.fromEntries(limits.map(({ name, unit }) => [name, Math.round(Number(values[name]) * unit)])) as ServerSettings["limits"];
  return (
    <>
      <div className="grid-three">
        {limits.map((limit) => (
          <TextField key={limit.name} label={limit.label} help={limit.help} inputMode="decimal" value={values[limit.name] ?? ""} problem={problemWith(limit)} onChange={(value) => setValues((all) => ({ ...all, [limit.name]: value }))} />
        ))}
      </div>
      <SaveRow changed={changed} problem={problem} onSave={() => update({ limits: next })} onReset={() => setValues(initial())} />
    </>
  );
}
