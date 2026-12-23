import type { FileChange } from "@newharness/protocol";
import { useState } from "react";
import { useSandboxProblem } from "../skills/facts.tsx";
import { attempt } from "../state/calls.ts";
import { changes, loadChanges, revertFile } from "../state/changes.ts";
import { useNoUndo } from "../state/folders.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { DiffCount, DiffView } from "../ui/diff-view.tsx";
import { ActionButton, Badge, Loading, Notice } from "../ui/parts.tsx";
import { PanelHead } from "./side-panel.tsx";

const words = strings.agent;
const tones = { added: "ok", modified: "plain", deleted: "danger" } as const;

/** Every file the conversation changed since it began, with what changed in it. */
export function ChangesPanel({ conversationId }: { conversationId: string }) {
  const { list, problem } = useStore(changes);
  const noSandbox = useSandboxProblem();
  const noUndo = useNoUndo(conversationId);
  const [reverting, setReverting] = useState<FileChange | null>(null);
  const revert = async (path: string): Promise<void> => {
    await attempt(() => revertFile(conversationId, path));
    setReverting(null);
  };
  const total = (list ?? []).reduce((sum, each) => ({ added: sum.added + each.added, removed: sum.removed + each.removed }), { added: 0, removed: 0 });
  return (
    <>
      <PanelHead><h2>{words.changes}</h2></PanelHead>
      <div className="panel-body changes">
        {problem && <Notice tone="error" action={<ActionButton small action={() => loadChanges(conversationId)}>{strings.retry}</ActionButton>}>{problem}</Notice>}
        {!list && !problem && <Loading />}
        {list?.length === 0 && <p className="empty">{noUndo ? strings.folders.noUndo : noSandbox ? words.noSnapshots : words.noChanges}</p>}
        {list && list.length > 0 && <p className="help" role="status">{words.files(list.length)} <DiffCount {...total} /></p>}
        {list?.map((change) => (
          <details key={change.path} className="change" open={list.length === 1}>
            <summary><code className="change-path">{change.path}</code>{change.status !== "modified" && <Badge tone={tones[change.status]}>{words.statuses[change.status]}</Badge>}{!change.binary && <DiffCount added={change.added} removed={change.removed} />}</summary>
            {change.binary ? <p className="help">{words.binary}</p> : change.diff ? <DiffView diff={change.diff} label={change.path} /> : <p className="help">{words.noDiff}</p>}
            <Button small needsServer onClick={() => setReverting(change)}>{words.revert}</Button>
          </details>
        ))}
      </div>
      {reverting && <ConfirmDialog danger title={words.revertTitle} text={words.revertText(reverting.path, reverting.status)} action={words.revert} onClose={() => setReverting(null)} onConfirm={() => void revert(reverting.path)} />}
    </>
  );
}
