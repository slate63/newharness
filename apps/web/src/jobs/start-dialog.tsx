import type { Start, StartDraft } from "@newharness/protocol";
import { useEffect, useId, useState } from "react";
import { ModeChoice } from "../agent/modes.tsx";
import { attempt } from "../state/calls.ts";
import { connectors } from "../state/connectors.ts";
import { gitHosts, loadGitHosts } from "../state/git-hosts.ts";
import { projects } from "../state/projects.ts";
import { useResearchReady } from "../state/research.ts";
import { saveStart } from "../state/starts.ts";
import { useStore } from "../state/store.ts";
import { workspaces } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { useAttemptHere } from "../ui/attempt-here.tsx";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { SelectField, Switch, TextArea, TextField } from "../ui/field.tsx";
import { ActionButton, CopyButton } from "../ui/parts.tsx";
import { canCopy, OwnCopy } from "../workspaces/copies.tsx";
import { resolveWorkspace, usualWorkspace, WorkspaceSelect } from "../workspaces/workspace-select.tsx";
import { changeWhen, draftOf, formOf, isPrivate, isTimed, problemOf, settleMode, type StartForm, toolsFor, type WhenKind } from "./start-form.ts";
import { WhenFields } from "./start-when.tsx";
import { LimitFields, ModelField, WebChoice } from "./work-fields.tsx";

const words = strings.starts;
const options = <Key extends string>(texts: Record<Key, string>) => (Object.keys(texts) as Key[]).map((key) => <option key={key} value={key}>{texts[key]}</option>);

/** Makes or changes work that begins by itself. */
export function StartDialog({ start, onClose, onSaved }: { start: Start | null; onClose: () => void; onSaved: (start: Start) => void }) {
  const [form, setForm] = useState(() => formOf(start, usualWorkspace(workspaces.get().list ?? []), Intl.DateTimeFormat().resolvedOptions().timeZone));
  const [problem, attemptHere] = useAttemptHere();
  const hosts = useStore(gitHosts) ?? [];
  useEffect(() => { if (form.when === "git") void attempt(loadGitHosts, () => undefined); }, [form.when]);
  const change = (next: Partial<StartForm>): void => setForm((before) => ({ ...before, ...next }));
  const missing = problemOf(form, hosts);
  const save = (): Promise<unknown> => attemptHere(async () => {
    const workspaceId = form.does === "agent" ? await resolveWorkspace(form.workspace) : "";
    if (workspaceId) change({ workspace: workspaceId });
    const saved = await saveStart({ ...(start && { id: start.id }), start: draftOf(form, workspaceId, hosts) });
    onClose();
    onSaved(saved);
  });
  const address = start?.when.kind === "address" && form.when === "address" ? start.address : null;
  return (
    <Dialog wide title={start ? words.editTitle(start.name) : words.createTitle} onClose={onClose}>
      <form onSubmit={(event) => event.preventDefault()}>
        <TextField label={words.name} value={form.name} onChange={(name) => change({ name })} maxLength={120} autoComplete="off" autoFocus={!start} />
        <SelectField label={words.when} value={form.when} onChange={(when) => setForm((before) => changeWhen(before, when as WhenKind))}>{options(words.kinds)}</SelectField>
        <WhenFields form={form} hosts={hosts} onChange={change} />
        {form.when === "address" && (address
          ? <div className="secret"><span className="card-label">{words.address}</span><code>{address}</code><CopyButton iconOnly small text={address} label={words.secret.copyAddress} /><p className="help">{words.addressHelp}</p></div>
          : <p className="help">{words.addressLater}</p>)}
        <DoesChoice value={form.does} onChange={(does) => change({ does })} />
        <TextArea label={form.does === "tell" ? words.tellTask : words.task} help={form.does === "tell" ? words.optional : words.taskHelp} rows={4} maxLength={100_000} value={form.prompt} onChange={(prompt) => change({ prompt })} />
        {form.does === "agent" && <AgentFields form={form} onChange={change} />}
        {form.does === "chat" && <ProjectField value={form.projectId} onChange={(projectId) => change({ projectId })} />}
        {form.does !== "tell" && <WebChoice on={form.web} asks={isPrivate(form, hosts)} onChange={(web) => change({ web })} />}
        {form.does !== "tell" && <ModelField value={form.model} onChange={(model) => change({ model })} />}
        {form.does !== "tell" && <Rules form={form} onChange={change} />}
        {form.does !== "tell" && <Tools form={form} onChange={change} />}
        <Switch label={words.enabled} help={form.when === "repeat" || form.when === "once" ? words.enabledHelp : undefined} needsServer={false} checked={form.enabled} onChange={(enabled) => change({ enabled })} />
        {problem}
        <div className="dialog-actions dialog-actions-stay">
          <Button onClick={onClose}>{strings.cancel}</Button>
          <ActionButton type="submit" look="primary" busyLabel={strings.saving} blocked={missing && words.problems[missing]} action={save}>{strings.save}</ActionButton>
        </div>
      </form>
    </Dialog>
  );
}

function DoesChoice({ value, onChange }: { value: StartForm["does"]; onChange: (does: StartForm["does"]) => void }) {
  const name = useId(), hasResearch = useResearchReady();
  const does = Object.keys(words.does) as (keyof typeof words.does)[];
  return (
    <fieldset className="mode-choice">
      <legend>{words.what}</legend>
      {does.map((each) => (each !== "research" || hasResearch) && (
        <label key={each} className="radio-card">
          <input type="radio" name={name} disabled={each === "research"} checked={each === value} onChange={() => { if (each !== "research") onChange(each); }} />
          <span><strong>{words.does[each]}</strong><small>{words.doesHelp[each]}</small></span>
        </label>
      ))}
    </fieldset>
  );
}

type Part = { form: StartForm; onChange: (change: Partial<StartForm>) => void };

function AgentFields({ form, onChange }: Part) {
  const timed = isTimed(form.when);
  const all = useStore(workspaces, (state) => state.list) ?? [];
  return (
    <>
      <WorkspaceSelect value={form.workspace} onChange={(workspace) => { const ownCopy = form.ownCopy && canCopy(all.find(({ id }) => id === workspace)); onChange({ workspace, ownCopy, mode: settleMode({ ...form, ownCopy }).mode }); }} />
      <OwnCopy workspaceId={form.workspace} checked={form.ownCopy} onChange={(ownCopy) => { const { mode } = settleMode({ ...form, ownCopy }); onChange({ ownCopy, mode }); }} />
      <ModeChoice modes={timed || form.ownCopy ? undefined : ["ask", "plan"]} value={form.mode} onChange={(mode) => onChange({ mode })} />
      {!timed && !form.ownCopy && <p className="help">{words.copyNeeded}</p>}
      <Switch label={words.hosts} help={words.hostsHelp} needsServer={false} checked={form.hosts} onChange={(hosts) => onChange({ hosts })} />
      <LimitFields turns={form.turns} minutes={form.minutes} onChange={onChange} />
    </>
  );
}

function ProjectField({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const list = useStore(projects, (state) => state.list) ?? [];
  if (list.length === 0 && !value) return null;
  return (
    <SelectField label={words.project} value={value} onChange={onChange}>
      <option value="">{words.noProject}</option>
      {value && !list.some(({ id }) => id === value) && <option value={value}>{words.projectGone}</option>}
      {list.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </SelectField>
  );
}

function Rules({ form: { ifStillGoing, tellMe, whenAsked, withLast }, onChange }: Part) {
  return (
    <>
      <div className="grid-three">
        <SelectField label={words.stillGoing} value={ifStillGoing} onChange={(value) => onChange({ ifStillGoing: value as StartDraft["ifStillGoing"] })}>{options(words.going)}</SelectField>
        <SelectField label={words.tellMe} value={tellMe} onChange={(value) => onChange({ tellMe: value as StartDraft["tellMe"] })}>{options(words.tellings)}</SelectField>
        <SelectField label={words.whenAsked} help={words.askedHelp[whenAsked]} value={whenAsked} onChange={(value) => onChange({ whenAsked: value as StartDraft["whenAsked"] })}>{options(words.asked)}</SelectField>
      </div>
      <Switch label={words.withLast} needsServer={false} checked={withLast} onChange={(on) => onChange({ withLast: on })} />
    </>
  );
}

/** Naming a tool answers its card ahead, so what that means stands right below the names. */
function Tools({ form, onChange }: Part) {
  const { tools, does, workspace, projectId, when } = form;
  const list = useStore(connectors, (state) => state.list) ?? [];
  const allWorkspaces = useStore(workspaces, (state) => state.list) ?? [], allProjects = useStore(projects, (state) => state.list) ?? [];
  const there = toolsFor(list, does === "agent" ? workspace : null);
  const away = tools.filter((full) => !there.some((tool) => tool.full === full)).map((full) => ({ full, label: words.toolAway(full) }));
  const place = does === "agent" ? (allWorkspaces.find(({ id }) => id === workspace)?.name ?? strings.workspaces.newOne) : allProjects.find(({ id }) => id === projectId)?.name;
  return (
    <>
      <details className="start-tools">
        <summary>{words.tools}: {words.toolCount(tools.length)}</summary>
        {there.length + away.length === 0 ? <p className="help">{words.noTools}</p> : (
          <div role="group" aria-label={words.tools}>
            {[...away, ...there].map(({ full, label }) => <label key={full} className="radio"><input type="checkbox" checked={tools.includes(full)} onChange={({ target }) => onChange({ tools: target.checked ? [...tools, full] : tools.filter((each) => each !== full) })} /><span>{label}</span></label>)}
          </div>
        )}
      </details>
      {tools.length > 0 && <p className="help">{[place && words.toolsPlace(place), words.toolsStill, !isTimed(when) && words.toolsOutside, words.toolsChange].filter(Boolean).join(" ")}</p>}
    </>
  );
}
