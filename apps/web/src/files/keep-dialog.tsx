import type { MadeFile } from "@newharness/protocol";
import { attempt, call } from "../state/calls.ts";
import { useFeature } from "../state/server-info.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { ActionButton, Notice } from "../ui/parts.tsx";
import { useKeepPlace } from "./keep-place.tsx";

const words = strings.files;

/** Copies a file to where it outlives the conversation, or as text beside it. */
export function KeepDialog({ file: { id, conversationId, name, mediaType }, onClose }: { file: MadeFile; onClose: () => void }) {
  const hasPanel = useFeature("panel");
  // Known by its name only. What turns out to be no text is refused by the server.
  const maybeText = mediaType.startsWith("text/") || mediaType === "application/json";
  const { place, target, fields } = useKeepPlace(conversationId, { withPanel: hasPanel && maybeText });
  const keep = (): Promise<unknown> => attempt(async () => {
    const chosen = place === "panel" ? { to: { panel: true as const }, called: words.inPanel } : target;
    if (!chosen) return;
    const kept = await call("files.keep", { conversationId, id, to: chosen.to });
    onClose();
    showToast("info", words.kept(kept.name, chosen.called));
  });
  return (
    <Dialog title={words.keepTitle(name)} onClose={onClose}>
      {!place ? <Notice>{words.nowhere}</Notice> : <><p className="help">{words.keepText}</p>{fields}</>}
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        {place && <ActionButton look="primary" action={keep}>{words.keep}</ActionButton>}
      </div>
    </Dialog>
  );
}
