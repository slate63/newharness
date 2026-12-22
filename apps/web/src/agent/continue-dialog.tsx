import type { Conversation } from "@newharness/protocol";
import { useState } from "react";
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
  const start = (): Promise<unknown> =>
    attempt(async () => {
      const made = await call("conversations.continueAsAgent", { id: conversation.id, workspaceId: await resolveWorkspace(workspace) });
      putConversation(made);
      onClose();
      go({ screen: "conversation", id: made.id });
    });
  return (
    <Dialog title={words.continueTitle} onClose={onClose}>
      <p>{words.continueText}</p>
      <WorkspaceSelect value={workspace} onChange={setWorkspace} />
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" busyLabel={words.continuing} action={start}>{words.continueAction}</ActionButton>
      </div>
    </Dialog>
  );
}
