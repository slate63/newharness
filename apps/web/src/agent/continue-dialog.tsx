import type { Conversation } from "@newharness/protocol";
import { useEffect, useId, useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { putConversation } from "../state/conversations.ts";
import { go } from "../state/route.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { ActionButton } from "../ui/parts.tsx";
import { newWorkspace, resolveWorkspace, WorkspaceSelect } from "../workspaces/workspace-select.tsx";

const words = strings.agent;

/** Starts agent work from a chat. The chat itself stays as it is. */
export function ContinueDialog({ conversation, onClose }: { conversation: Conversation; onClose: () => void }) {
  const [workspace, setWorkspace] = useState(newWorkspace);
  const helpId = useId();
  /** Null until the server has said how many there are. */
  const [count, setCount] = useState<number | null>(null);
  const [copies, setCopies] = useState(true);
  useEffect(() => {
    let wanted = true;
    void attempt(() => call("files.list", { conversationId: conversation.id })).then((found) => { if (wanted) setCount(found?.files.filter((file) => !file.gone).length ?? 0); });
    return () => { wanted = false; };
  }, [conversation.id]);
  const start = (): Promise<unknown> =>
    attempt(async () => {
      const made = await call("conversations.continueAsAgent", { id: conversation.id, workspaceId: await resolveWorkspace(workspace), ...(count && copies ? { files: true } : {}) });
      putConversation(made);
      onClose();
      go({ screen: "conversation", id: made.id });
    });
  return (
    <Dialog title={words.continueTitle} onClose={onClose}>
      <p>{words.continueText}</p>
      <WorkspaceSelect value={workspace} onChange={setWorkspace} />
      {count !== null && count > 0 && (
        <div>
          <label className="radio"><input type="checkbox" checked={copies} aria-describedby={helpId} onChange={(event) => setCopies(event.target.checked)} />{strings.files.copyToWorkspace(count)}</label>
          <p className="help" id={helpId}>{strings.files.copyHelp}</p>
        </div>
      )}
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" blocked={count === null ? strings.loading : null} busyLabel={words.continuing} action={start}>{words.continueAction}</ActionButton>
      </div>
    </Dialog>
  );
}
