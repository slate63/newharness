import { useState } from "react";
import type { ReasoningEffort, Result } from "@newharness/protocol";
import { choosable } from "../conversation/model-menu.tsx";
import { type ReadHelper, saveHelper, tryChoice, tryHelper, updateHelper } from "../state/helpers.ts";
import { models, nameAmong } from "../state/models.ts";
import { projects } from "../state/projects.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { useAttemptHere } from "../ui/attempt-here.tsx";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { SelectField, TextArea, TextField } from "../ui/field.tsx";
import { ActionButton, Notice } from "../ui/parts.tsx";
import { HelperFacts } from "./helper-facts.tsx";
import { type HelperFields, instructionsIn, usualSteps, withFields } from "./helper-text.ts";

const words = strings.helpers;
const mostSteps = 200;
const toolSets = { look: ["read", "search", "find"], change: ["read", "search", "find", "edit", "write"] };
/** All that a helper can have, in the server's order. */
const allTools = ["read", "search", "find", "edit", "write", "run", "activate_skill", "call_tool"];
const efforts = Object.keys(strings.chat.efforts) as ReasoningEffort[];
type ToolSet = keyof typeof words.choices;

const fresh: HelperFields = { name: "", description: "", tools: toolSets.look, model: "inherit", effort: null, steps: usualSteps, keepsNotes: false, instructions: "" };
const same = (one: readonly string[], other: readonly string[]): boolean => one.join() === other.join();
const choiceOf = (tools: string[]): ToolSet => (same(tools, toolSets.look) ? "look" : same(tools, toolSets.change) ? "change" : "choose");

/** What the dialog begins with. `text` is null while the form is shown, and `made` is the text as it was when it was opened. */
function begin(from: ReadHelper | null) {
  const fields: HelperFields = from ? { ...from.helper, instructions: instructionsIn(from.text) } : fresh;
  // A file that cannot be read any more has nothing to fill the form with.
  const text = from?.helper.problem ? from.text : null;
  return { from, first: fields, fields, steps: String(fields.steps), choice: choiceOf(fields.tools), projectId: from?.helper.placeId ?? "", notes: from?.helper.notes ?? "", text, made: text };
}

/** Writes a new helper, or changes one that the person wrote. */
export function HelperForm({ from: opened, onClose }: { from: ReadHelper | null; onClose: () => void }) {
  const [state, setState] = useState(() => begin(opened));
  const [problem, attemptHere] = useAttemptHere();
  const allProjects = useStore(projects, ({ list }) => list) ?? [];
  const { from, first, fields, steps, choice, projectId, notes, text, made } = state;
  const change = (next: Partial<typeof state>): void => setState((before) => ({ ...before, ...next }));
  const set = (next: Partial<HelperFields>): void => setState((before) => ({ ...before, fields: { ...before.fields, ...next } }));

  const wanted = Number(steps);
  const badSteps = Number.isInteger(wanted) && wanted >= 1 && wanted <= mostSteps ? null : strings.server.number("1", String(mostSteps));
  const written = (): string => withFields(from?.text ?? "", from && first, { ...fields, name: fields.name.trim(), description: fields.description.trim(), steps: badSteps ? first.steps : wanted }, from?.helper.servers ?? []);
  const place = from?.helper.placeId ?? "";
  const unsaved = (text ?? written()) !== (from?.text ?? withFields("", null, fresh, [])) || badSteps !== null || projectId !== place || notes !== (from?.helper.notes ?? "");
  const blocked = text === null ? (!fields.name.trim() || !fields.description.trim() ? strings.passwords.required : badSteps) : text.trim() ? null : strings.passwords.required;

  const keep = async (): Promise<ReadHelper> => {
    const file = text ?? written();
    const isNew = !from || file !== from.text || projectId !== place;
    let helper = isNew ? await saveHelper({ ...(from && { id: from.helper.id }), projectId: projectId || null, text: file }) : from.helper;
    // From here on it is there, also when its notes are refused.
    const saved = { helper, text: file };
    if (from && notes !== from.helper.notes) {
      setState((before) => ({ ...before, from: saved }));
      await updateHelper({ id: helper.id, notes });
      helper = { ...helper, notes };
    }
    showToast("info", words.saved(helper.name));
    return { helper, text: file };
  };
  const save = (stay: boolean): Promise<unknown> => attemptHere(async () => { const saved = await keep(); if (stay) setState(begin(saved)); else onClose(); });
  const savesFirst = !from || unsaved;
  /** Only what is saved can be asked about or tried. */
  const upToDate = async (): Promise<ReadHelper> => {
    if (from && !savesFirst) return from;
    const saved = await keep();
    setState({ ...begin(saved), ...(text !== null && { text: saved.text, made: saved.text }) });
    return saved;
  };
  const [asking, setAsking] = useState(false);
  const tryIt = (): Promise<unknown> => attemptHere(async () => { const saved = await upToDate(); onClose(); tryHelper(saved); });
  const showText = (): void => { const file = written(); change({ text: file, made: file }); };
  return (
    <Dialog wide title={from ? words.editTitle(from.helper.name) : words.create} unsaved={unsaved} onClose={onClose}>
      <div className="helper-form">
        {from && <HelperFacts helper={from.helper} />}
        {text !== null ? (
          <div className="helper-file"><TextArea label={words.text} help={words.textHelp} rows={16} maxLength={32_768} spellCheck={false} autoCapitalize="none" value={text} onChange={(next) => change({ text: next })} /></div>
        ) : (
          <>
            <TextField label={words.name} help={words.nameHelp} value={fields.name} onChange={(name) => set({ name })} maxLength={60} spellCheck={false} autoCapitalize="none" autoComplete="off" autoFocus={!from} />
            <TextField label={words.when} help={words.whenHelp} value={fields.description} onChange={(description) => set({ description })} maxLength={1024} autoComplete="off" />
            <TextArea label={words.instructions} help={words.instructionsHelp} rows={8} value={fields.instructions} onChange={(instructions) => set({ instructions })} />
            <fieldset className="choices">
              <legend>{words.may}</legend>
              {(Object.keys(words.choices) as ToolSet[]).map((each) => (
                <label key={each} className="radio-card">
                  <input type="radio" name="helper-may" checked={choice === each} onChange={() => { change({ choice: each }); if (each !== "choose") set({ tools: toolSets[each] }); }} />
                  <span><strong>{words.choices[each]}</strong><small>{words.choiceHelp[each]}</small></span>
                </label>
              ))}
            </fieldset>
            {choice === "choose" && (
              <div className="helper-tools" role="group" aria-label={words.tools}>
                {allTools.map((tool) => <label key={tool} className="radio"><input type="checkbox" checked={fields.tools.includes(tool)} onChange={({ target }) => set({ tools: allTools.filter((each) => (each === tool ? target.checked : fields.tools.includes(each))) })} />{strings.tools.names[tool]}</label>)}
              </div>
            )}
            <div className="grid-three">
              <ModelField value={fields.model} onChange={(model) => set({ model })} />
              <SelectField label={words.effort} value={fields.effort ?? ""} onChange={(effort) => set({ effort: (effort || null) as ReasoningEffort | null })}>
                <option value="">{words.sameEffort}</option>
                {efforts.map((effort) => <option key={effort} value={effort}>{strings.chat.efforts[effort]}</option>)}
              </SelectField>
              <TextField label={words.steps} inputMode="numeric" value={steps} onChange={(next) => change({ steps: next })} problem={badSteps} />
            </div>
            <label className="radio"><input type="checkbox" checked={fields.keepsNotes} onChange={({ target }) => set({ keepsNotes: target.checked })} />{words.keepsNotes}</label>
          </>
        )}
        {from?.helper.notes && <TextArea label={words.notes} help={words.notesHelp} rows={4} maxLength={4000} value={notes} onChange={(next) => change({ notes: next })} />}
        {(allProjects.length > 0 || projectId) && (
          <SelectField label={words.where} value={projectId} onChange={(next) => change({ projectId: next })}>
            <option value="">{words.everywhere}</option>
            {allProjects.map(({ id, name }) => <option key={id} value={id}>{words.onlyIn(name)}</option>)}
          </SelectField>
        )}
        {asking && <Choice blocked={blocked ?? (from && !from.helper.enabled ? words.isOff : null)} unsaved={savesFirst} upToDate={upToDate} />}
        {problem}
      </div>
      <div className="dialog-actions dialog-actions-stay helper-actions">
        {text === null ? <Button onClick={showText}>{words.asText}</Button>
          // Only the server reads a file, so what was changed in the text has to be saved before the form can show it.
          : text === made && !from?.helper.problem ? <Button onClick={() => change({ text: null })}>{words.asForm}</Button>
          : <ActionButton blocked={blocked} action={() => save(true)}>{words.saveAsForm}</ActionButton>}
        <Button aria-expanded={asking} onClick={() => setAsking(!asking)}>{words.choose}</Button>
        <ActionButton blocked={blocked} action={tryIt}>{savesFirst ? words.saveAndTry : words.tryIt}</ActionButton>
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" blocked={blocked} busyLabel={strings.saving} action={() => save(false)}>{strings.save}</ActionButton>
      </div>
    </Dialog>
  );
}

/** Asks the model which helper it would choose for a sentence. */
function Choice({ blocked, unsaved, upToDate }: { blocked: string | null; unsaved: boolean; upToDate: () => Promise<ReadHelper> }) {
  const [sentence, setSentence] = useState("");
  const [answer, setAnswer] = useState<Result<"helpers.tryChoice"> | null>(null);
  const [problem, attemptHere] = useAttemptHere();
  const ask = (): Promise<unknown> => attemptHere(async () => {
    setAnswer(null);
    const { helper } = await upToDate();
    setAnswer(await tryChoice({ text: sentence.trim(), projectId: helper.placeId }));
  });
  return (
    <section className="helper-choice" aria-label={words.choose}>
      <TextField label={words.sentence} help={words.chooseHelp} value={sentence} onChange={setSentence} maxLength={4000} autoComplete="off" autoFocus />
      <ActionButton blocked={blocked ?? (sentence.trim() ? null : strings.passwords.required)} busyLabel={words.asking} action={ask}>{unsaved ? words.saveAndAsk : words.ask}</ActionButton>
      <div role="status">
        {answer && <Notice>{answer.helper === null ? words.choseNone : words.chose(answer.helper)}</Notice>}
        {answer?.said && <><p className="help">{words.itSaid}</p><p className="helper-said" tabIndex={0}>{answer.said}</p></>}
      </div>
      {problem}
    </section>
  );
}

/** A connection is named as a file names it. By its id when another one has the same name. */
function ModelField({ value, onChange }: { value: string; onChange: (model: string) => void }) {
  const connections = useStore(models, (state) => state.connections);
  const choices = choosable(connections).map(({ connection, models: list }) => {
    const { id, name } = connection;
    const twice = (connections ?? []).filter((each) => each.name.toLowerCase() === name.toLowerCase()).length > 1;
    return { connection, list: list.map((model) => ({ model, named: `${twice || /\s\s|^\s|\s$/.test(name) ? id : name}/${model.id}` })) };
  });
  const listed = ["inherit", "main", "utility", ...choices.flatMap(({ list }) => list.map(({ named }) => named))].includes(value);
  return (
    <SelectField label={words.model} value={value} onChange={onChange}>
      <option value="inherit">{words.sameModel}</option>
      <option value="main">{words.models.main}</option>
      <option value="utility">{words.models.utility}</option>
      {!listed && <option value={value}>{value}</option>}
      {choices.map(({ connection, list }) => <optgroup key={connection.id} label={connection.name}>{list.map(({ model, named }) => <option key={model.id} value={named}>{nameAmong(model.id, connection.models)}</option>)}</optgroup>)}
    </SelectField>
  );
}
