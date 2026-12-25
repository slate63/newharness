import { useState } from "react";
import { commentsWith } from "../conversation/history.ts";
import { attempt, call } from "../state/calls.ts";
import { changes, isShared, loadChanges, whyNoUndo } from "../state/changes.ts";
import { changeDraft } from "../state/drafts.ts";
import { conversations } from "../state/conversations.ts";
import { openConversation } from "../state/open-conversation.ts";
import { useStore } from "../state/store.ts";
import { useWorkspace } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { ActionButton, Loading, Notice } from "../ui/parts.tsx";

const words = strings.agent;
type What = "files" | "conversation" | "both";
const choices: What[] = ["both", "files", "conversation"];
const unknown = { overview: null, problem: null };

/** Goes back to just before a message, and says afterwards what could not be brought back. */
export function RewindDialog({ id, eventId, text, onClose }: { id: string; eventId: string; text: string; onClose: () => void }) {
  // Where files cannot be put back, only the conversation goes back.
  const { overview, problem } = useStore(changes, (state) => (state.conversationId === id ? state : unknown));
  const comments = useStore(openConversation, ({ current }) => (current?.id === id ? commentsWith(current.events, eventId) : 0));
  const isHeld = useWorkspace(useStore(conversations, ({ byId }) => byId[id]?.workspaceId))?.held !== undefined;
  const noFiles = overview !== null && !overview.rewind;
  const [chosen, setWhat] = useState<What>("both");
  const what = noFiles ? "conversation" : chosen;
  const [notes, setNotes] = useState<string[] | null>(null);
  const rewind = (): Promise<unknown> =>
    attempt(async () => {
      const result = await call("changes.rewind", { conversationId: id, eventId, what });
      // The message is gone from the conversation, so it goes back to where it can be written differently.
      if (what !== "files") changeDraft(id, (draft) => (draft.text ? draft : { ...draft, text }));
      void loadChanges(id);
      if (result.notes.length === 0) onClose();
      else setNotes(result.notes);
    });
  return (
    <Dialog title={words.rewindTitle} onClose={onClose}>
      {notes ? (
        <>
          <Notice tone="warn"><strong>{words.rewindNotes}</strong><ul className="plain-list">{notes.map((note) => <li key={note}>{note}</li>)}</ul></Notice>
          <div className="dialog-actions"><Button look="primary" onClick={onClose}>{strings.close}</Button></div>
        </>
      ) : !overview && !problem ? <Loading /> : (
        <>
          <fieldset className="choices">
            <legend>{words.rewindWhat}</legend>
            {(noFiles ? (["conversation"] as const) : choices).map((each) => <label key={each} className="radio-card"><input type="radio" name="what" checked={each === what} onChange={() => setWhat(each)} /><span><strong>{words.rewindChoices[each]}</strong><small>{words.rewindHelp[each]}</small></span></label>)}
          </fieldset>
          {noFiles && <p className="help">{isShared(overview) ? strings.folders.singly : (whyNoUndo(overview) ?? strings.files.changes.nothingToGoBackTo)}</p>}
          {what !== "conversation" && <p className="help">{isHeld ? strings.folders.heldUndo : words.rewindLimits}</p>}
          {what !== "files" && comments > 0 && <p className="help">{strings.comments.notBack(comments)}</p>}
          <div className="dialog-actions">
            <Button onClick={onClose}>{strings.cancel}</Button>
            <ActionButton look="danger" action={rewind}>{words.rewind}</ActionButton>
          </div>
        </>
      )}
    </Dialog>
  );
}
