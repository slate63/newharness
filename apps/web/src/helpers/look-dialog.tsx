import { useState } from "react";
import { RequestError } from "../protocol-client.ts";
import { type ReadHelper, readHelper, updateHelper } from "../state/helpers.ts";
import { Fact, Names } from "../skills/facts.tsx";
import { strings } from "../strings.ts";
import { useAttemptHere } from "../ui/attempt-here.tsx";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { TextArea } from "../ui/field.tsx";
import { ActionButton, Notice } from "../ui/parts.tsx";
import { HelperFacts, modelOf } from "./helper-facts.tsx";

const words = strings.helpers;

/** The whole file of a helper that somebody else wrote. Switching it on agrees to the text that is shown, and to no other. */
export function LookDialog({ from, place, onClose }: { from: ReadHelper; place: string; onClose: () => void }) {
  const [{ helper, text }, setShown] = useState(from);
  const [notes, setNotes] = useState(from.helper.notes);
  const [again, setAgain] = useState(false);
  const [problem, attemptHere] = useAttemptHere();
  const turnOn = (): Promise<unknown> => attemptHere(async () => {
    try {
      await updateHelper({ id: helper.id, enabled: true, hash: helper.hash });
      onClose();
    } catch (error) {
      if (!(error instanceof RequestError) || error.code !== "conflict") throw error;
      setShown(await readHelper(helper));
      setAgain(true);
    }
  });
  const saveNotes = (): Promise<unknown> => attemptHere(async () => { await updateHelper({ id: helper.id, notes }); onClose(); });
  return (
    <Dialog wide title={helper.name} onClose={onClose}>
      <p className="help">{words.strangerText(place)}</p>
      {again && <div role="alert"><Notice tone="warn">{words.readAgain}</Notice></div>}
      <p>{helper.description}</p>
      <HelperFacts helper={helper} />
      {!helper.problem && (
        <dl className="facts-list">
          <Fact name={words.tools}>{helper.tools.length ? <Names list={helper.tools} /> : words.rights.none}</Fact>
          <Fact name={words.model}>{modelOf(helper)}</Fact>
        </dl>
      )}
      {text && (
        <section aria-label={words.text}>
          <h3>{words.text}</h3>
          <pre className="subject instructions" tabIndex={0}><code>{text}</code></pre>
        </section>
      )}
      {from.helper.notes && <TextArea label={words.notes} help={words.notesHelp} rows={4} maxLength={4000} value={notes} onChange={setNotes} />}
      {problem}
      <div className="dialog-actions dialog-actions-stay">
        {notes !== from.helper.notes && <ActionButton action={saveNotes}>{strings.save}</ActionButton>}
        <Button onClick={onClose}>{strings.close}</Button>
        {!helper.enabled && !helper.problem && <ActionButton look="primary" action={turnOn}>{words.turnOn}</ActionButton>}
      </div>
    </Dialog>
  );
}
