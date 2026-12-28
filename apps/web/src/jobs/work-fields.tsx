import type { JobLimits, ModelRef, Params, PermissionMode } from "@newharness/protocol";
import { ModeChoice } from "../agent/modes.tsx";
import { choosable } from "../conversation/model-menu.tsx";
import { models, nameAmong } from "../state/models.ts";
import { useStore } from "../state/store.ts";
import { useWebReady, webStatus } from "../state/web.ts";
import { strings } from "../strings.ts";
import { SelectField, Switch, TextArea, TextField } from "../ui/field.tsx";
import { OwnCopy } from "../workspaces/copies.tsx";
import { WorkspaceSelect } from "../workspaces/workspace-select.tsx";

const words = strings.jobs;

/** What a job is begun with. Limits are text while they are typed; empty means the server's own. */
export type Work = { title: string; prompt: string; workspace: string; ownCopy: boolean; mode: PermissionMode; model: ModelRef | null; turns: string; minutes: string; web: boolean };
const highest: JobLimits = { turns: 1000, minutes: 10_000 };

const limitProblem = (text: string, most: number): string | null => {
  const value = Number(text);
  return text.trim() === "" || (Number.isInteger(value) && value >= 1 && value <= most) ? null : strings.server.number("1", String(most));
};
export const workProblem = (work: Work): string | null => (!work.prompt.trim() ? strings.passwords.required : (limitProblem(work.turns, highest.turns) ?? limitProblem(work.minutes, highest.minutes)));
export const workLimits = ({ turns, minutes }: Work): NonNullable<Params<"jobs.create">["limits"]> => ({ ...(turns.trim() && { turns: Number(turns) }), ...(minutes.trim() && { minutes: Number(minutes) }) });

const encode = (ref: ModelRef | null): string => (ref ? JSON.stringify([ref.connectionId, ref.model]) : "");
function decode(value: string): ModelRef | null {
  if (!value) return null;
  const [connectionId, model] = JSON.parse(value) as [string, string];
  return { connectionId, model };
}

/**
 * Nobody is there when it searches, so agreeing here agrees to all its searches, unless they ask because what starts it is private. Where the web is
 * off for everyone it can only be switched off.
 */
export function WebChoice({ on, asks = false, onChange }: { on: boolean; asks?: boolean; onChange: (on: boolean) => void }) {
  const ready = useWebReady("pages");
  const service = useStore(webStatus)?.service ?? "";
  const { use, searches, opens, off } = strings.web.work;
  return (ready || on) && <Switch label={use} help={!ready ? off : !service ? opens : asks ? strings.starts.webPrivate : searches(service)} needsServer={false} checked={on} onChange={onChange} />;
}

export function ModelField({ label = strings.chat.model, value, onChange }: { label?: string; value: ModelRef | null; onChange: (model: ModelRef | null) => void }) {
  const choices = choosable(useStore(models, (state) => state.connections));
  return (
    <SelectField label={label} value={encode(value)} onChange={(next) => onChange(decode(next))}>
      <option value="">{words.mainModel}</option>
      {choices.map(({ connection, models: list }) => <optgroup key={connection.id} label={connection.name}>{list.map((model) => <option key={model.id} value={encode({ connectionId: connection.id, model: model.id })}>{nameAmong(model.id, connection.models)}</option>)}</optgroup>)}
    </SelectField>
  );
}

export function LimitFields({ turns, minutes, help, onChange }: Pick<Work, "turns" | "minutes"> & { help?: string; onChange: (change: Partial<Pick<Work, "turns" | "minutes">>) => void }) {
  return (
    <div className="grid-two">
      <TextField label={words.turns} help={help} inputMode="numeric" value={turns} onChange={(next) => onChange({ turns: next })} problem={limitProblem(turns, highest.turns)} />
      <TextField label={words.minutes} help={words.minutesHelp} inputMode="numeric" value={minutes} onChange={(next) => onChange({ minutes: next })} problem={limitProblem(minutes, highest.minutes)} />
    </div>
  );
}

export function WorkFields({ work, titleLabel, titleHelp, onChange }: { work: Work; titleLabel: string; titleHelp?: string; onChange: (change: Partial<Work>) => void }) {
  return (
    <>
      <TextArea label={words.prompt} help={words.promptHelp} rows={5} maxLength={100_000} value={work.prompt} onChange={(prompt) => onChange({ prompt })} />
      <TextField label={titleLabel} help={titleHelp} value={work.title} onChange={(title) => onChange({ title })} maxLength={120} />
      <WorkspaceSelect value={work.workspace} onChange={(workspace) => onChange({ workspace, ownCopy: false })} />
      <OwnCopy workspaceId={work.workspace} checked={work.ownCopy} onChange={(ownCopy) => onChange({ ownCopy })} />
      <ModeChoice value={work.mode} onChange={(mode) => onChange({ mode })} />
      <p className="help">{words.modeNote}</p>
      <WebChoice on={work.web} onChange={(web) => onChange({ web })} />
      <ModelField value={work.model} onChange={(model) => onChange({ model })} />
      <LimitFields turns={work.turns} minutes={work.minutes} help={words.limitHelp} onChange={onChange} />
    </>
  );
}
