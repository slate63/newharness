import { type Hook, type HookAction, hookActionsAt, type HookDraft, HookPoint } from "@newharness/protocol";
import { useState } from "react";
import { saveHook } from "../state/hooks.ts";
import { useHelpers } from "../state/helpers.ts";
import { projects } from "../state/projects.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { useAttemptHere } from "../ui/attempt-here.tsx";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { SelectField, TextArea, TextField } from "../ui/field.tsx";
import { ActionButton, Notice } from "../ui/parts.tsx";
import { hostOf } from "./agree-card.tsx";
import { TryIt } from "./try-it.tsx";

const words = strings.hooks;
type Kind = HookAction["kind"];
type Fields = {
  name: string; point: HookPoint; kind: Kind; tools: string[]; pattern: string; in: HookDraft["in"]; seconds: string; required: boolean;
  /** Of every kind, so that nothing written is lost by looking at another one. */
  text: string; reason: string; helper: string; task: string; rounds: number; command: string; url: string; content: boolean;
};
const included = Object.keys(strings.helpers.about);
/** Tools whose use says something to a person. */
const tools = ["read", "search", "edit", "write", "run", "call_tool", "panel", "find", "activate_skill", "delegate"];
const mostSeconds = 120;

function fieldsOf(hook: Hook | null): Fields {
  const empty = { text: "", reason: "", helper: "checker", task: words.taskStart, rounds: 3, command: "", url: "", content: false };
  if (!hook) return { ...empty, name: "", point: "end", kind: "note", tools: [], pattern: "", in: "agent", seconds: "", required: false };
  const { name, point, action, pattern, seconds, required } = hook;
  return { ...empty, ...action, name, point, tools: hook.tools, pattern, in: hook.in, seconds: seconds === null ? "" : String(seconds), required };
}
function actionOf({ kind, text, reason, helper, task, rounds, command, url, content }: Fields): HookAction {
  switch (kind) {
    case "note": return { kind, text };
    case "refuse": return { kind, reason };
    case "helper": return { kind, helper, task, rounds };
    case "command": return { kind, command };
    case "address": return { kind, url: url.trim(), content };
  }
}
/** What has to be written for each kind. */
const isFilled = ({ kind, text, reason, task, command, url }: Fields): boolean => ({ note: text, refuse: reason, helper: task, command, address: url })[kind].trim() !== "";

/** Makes a hook, or changes one that the person made. */
export function HookDialog({ hook: opened, onClose }: { hook: Hook | null; onClose: () => void }) {
  const [hook, setHook] = useState(opened);
  const [first, setFirst] = useState(() => fieldsOf(opened));
  const [fields, setFields] = useState(first);
  const [projectId, setProjectId] = useState(opened?.placeId ?? "");
  /** Null takes the one that is kept away, and undefined leaves it. */
  const [secret, setSecret] = useState<string | null | undefined>(undefined);
  const [problem, attemptHere] = useAttemptHere();
  const allProjects = useStore(projects, ({ list }) => list) ?? [];
  const own = (useHelpers().list ?? []).filter(({ enabled, problem: broken }) => enabled && !broken).map(({ name }) => name);
  const set = (next: Partial<Fields>): void => setFields((before) => ({ ...before, ...next }));
  const { point, kind } = fields;
  const kinds = hookActionsAt[point];
  const aroundTools = point === "before-tool" || point === "after-tool", runs = kind === "command" || kind === "address", onlyAgent = kind === "command" || kind === "helper";
  const setPoint = (next: HookPoint): void => set({ point: next, ...(hookActionsAt[next].includes(kind) ? {} : { kind: hookActionsAt[next][0] as Kind }) });

  const wanted = fields.seconds.trim() === "" ? null : Number(fields.seconds);
  const badSeconds = wanted === null || (Number.isInteger(wanted) && wanted >= 1 && wanted <= mostSeconds) ? null : strings.server.number("1", String(mostSeconds));
  const unsaved = !hook || JSON.stringify(fields) !== JSON.stringify(first) || projectId !== (hook.placeId ?? "") || Boolean(secret) || (secret === null && hook.hasSecret);
  const blocked = !fields.name.trim() || !isFilled(fields) ? strings.passwords.required : runs ? badSeconds : null;
  const keep = async (): Promise<Hook> => {
    const saved = await saveHook({
      ...(hook && { id: hook.id }), projectId: projectId || null, ...(kind === "address" && secret !== undefined && { secret: secret?.trim() || null }),
      hook: { name: fields.name.trim(), point, tools: aroundTools ? fields.tools : [], pattern: aroundTools ? fields.pattern : "", in: onlyAgent ? "agent" : fields.in, action: actionOf(fields), seconds: runs ? wanted : null, required: runs && point === "before-tool" && fields.required },
    });
    setHook(saved);
    setFirst(fields);
    setSecret(undefined);
    showToast("info", words.saved(saved.name));
    return saved;
  };
  const host = hostOf(fields.url.trim());
  const helpers = [...new Set([...included, ...own, fields.helper])];
  return (
    <Dialog wide title={opened ? words.editTitle(opened.name) : words.newTitle} unsaved={unsaved && (hook !== null || JSON.stringify(fields) !== JSON.stringify(first))} onClose={onClose}>
      <div className="hook-form">
        {kind === "address" && fields.content && host && <Notice tone="warn">{words.sendsContent(host)}</Notice>}
        <div className="grid-two">
          <TextField label={words.name} value={fields.name} onChange={(name) => set({ name })} maxLength={60} autoComplete="off" autoFocus={!opened} />
          <SelectField label={words.when} value={point} onChange={(next) => setPoint(next as HookPoint)}>
            {HookPoint.options.map((each) => <option key={each} value={each}>{words.points[each]}</option>)}
          </SelectField>
        </div>
        <fieldset className="choices">
          <legend>{words.what}</legend>
          {kinds.map((each) => (
            <label key={each} className="radio-card">
              <input type="radio" name="hook-what" checked={kind === each} onChange={() => set({ kind: each })} />
              <span><strong>{words.actions[each]}</strong><small>{words.actionHelp[each]}</small></span>
            </label>
          ))}
        </fieldset>
        {kind === "note" && <TextArea label={words.text} rows={3} maxLength={4000} value={fields.text} onChange={(text) => set({ text })} />}
        {kind === "refuse" && <TextField label={words.reason} help={words.reasonHelp} maxLength={500} autoComplete="off" value={fields.reason} onChange={(reason) => set({ reason })} />}
        {kind === "helper" && (
          <>
            <TextArea label={words.task} rows={3} maxLength={4000} value={fields.task} onChange={(task) => set({ task })} />
            <div className="grid-two">
              <SelectField label={words.helper} value={fields.helper} onChange={(helper) => set({ helper })}>{helpers.map((each) => <option key={each}>{each}</option>)}</SelectField>
              <SelectField label={words.rounds} help={words.roundsHelp} value={String(fields.rounds)} onChange={(rounds) => set({ rounds: Number(rounds) })}>{["1", "2", "3"].map((each) => <option key={each}>{each}</option>)}</SelectField>
            </div>
          </>
        )}
        {kind === "command" && <TextArea label={words.command} help={words.commandHelp} rows={3} maxLength={4000} spellCheck={false} autoCapitalize="none" className="code-input" value={fields.command} onChange={(command) => set({ command })} />}
        {kind === "address" && (
          <>
            <TextField label={words.address} type="url" inputMode="url" placeholder="https://" maxLength={2000} spellCheck={false} autoCapitalize="none" autoComplete="off" value={fields.url} onChange={(url) => set({ url })} />
            <div>
              <label className="radio"><input type="checkbox" checked={fields.content} onChange={({ target }) => set({ content: target.checked })} />{words.content}</label>
              <p className="help">{words.contentHelp}</p>
            </div>
            <TextField label={words.secret} help={hook?.hasSecret && secret !== null ? words.secretKept : words.secretHelp} type="password" maxLength={500} autoComplete="off" value={secret ?? ""} onChange={(next) => setSecret(next || undefined)} />
            {hook?.hasSecret && <label className="radio"><input type="checkbox" checked={secret === null} onChange={({ target }) => setSecret(target.checked ? null : undefined)} />{words.removeSecret}</label>}
          </>
        )}
        {aroundTools && (
          <>
            <fieldset className="choices">
              <legend>{words.tools}</legend>
              <div className="helper-tools">
                {tools.map((tool) => <label key={tool} className="radio"><input type="checkbox" checked={fields.tools.includes(tool)} onChange={({ target }) => set({ tools: tools.filter((each) => (each === tool ? target.checked : fields.tools.includes(each))) })} />{strings.tools.names[tool]}</label>)}
              </div>
              <p className="help">{words.toolsHelp}</p>
            </fieldset>
            <TextField label={words.pattern} help={words.patternHelp} maxLength={300} spellCheck={false} autoCapitalize="none" autoComplete="off" value={fields.pattern} onChange={(pattern) => set({ pattern })} />
            {kind === "refuse" && (fields.tools.includes("run") || !fields.tools.length) && fields.pattern.trim() && <Notice>{words.notALock}</Notice>}
          </>
        )}
        {runs && <TextField label={words.seconds} help={words.secondsHelp} inputMode="numeric" value={fields.seconds} onChange={(seconds) => set({ seconds })} problem={badSeconds} />}
        {runs && point === "before-tool" && <label className="radio"><input type="checkbox" checked={fields.required} onChange={({ target }) => set({ required: target.checked })} />{words.required}</label>}
        <div className="grid-two">
          {!onlyAgent && (
            <SelectField label={words.where} value={fields.in} onChange={(place) => set({ in: place as HookDraft["in"] })}>
              {(["agent", "chat", "both"] as const).map((each) => <option key={each} value={each}>{words.places[each]}</option>)}
            </SelectField>
          )}
          {(allProjects.length > 0 || projectId) && (
            <SelectField label={words.belongs} value={projectId} onChange={setProjectId}>
              <option value="">{words.everywhere}</option>
              {allProjects.map(({ id, name }) => <option key={id} value={id}>{words.onlyIn(name)}</option>)}
            </SelectField>
          )}
        </div>
        <TryIt kind={kind} label={unsaved ? words.saveAndTry : words.tryIt} blocked={blocked} prepare={async () => (hook && !unsaved ? hook : await keep()).id} />
        {problem}
      </div>
      <div className="dialog-actions dialog-actions-stay">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" blocked={blocked} busyLabel={strings.saving} action={() => attemptHere(async () => { await keep(); onClose(); })}>{strings.save}</ActionButton>
      </div>
    </Dialog>
  );
}
