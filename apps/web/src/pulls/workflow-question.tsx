import { strings } from "../strings.ts";
import { ConfirmDialog } from "../ui/dialog.tsx";

const words = strings.pulls.commit;

/** Asked before a push that brings files to the host which it runs by itself. */
export function WorkflowQuestion({ files, busy = false, onConfirm, onClose }: { files: readonly string[]; busy?: boolean; onConfirm: () => void; onClose: () => void }) {
  return (
    <ConfirmDialog title={words.workflowsTitle} text={words.workflowsText} action={words.workflowsAction} busy={busy} onClose={onClose} onConfirm={onConfirm}>
      <p className="card-label">{words.workflowsFiles}</p>
      <ul className="names workflow-files">{files.map((path) => <li key={path}><code>{path}</code></li>)}</ul>
    </ConfirmDialog>
  );
}
