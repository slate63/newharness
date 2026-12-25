import type { ChangesOverview, FileChange } from "@newharness/protocol";
import { useState } from "react";
import { CommitDialog } from "../pulls/commit-dialog.tsx";
import { PullsBeside } from "../pulls/pull-panel.tsx";
import { ReviewsBeside } from "../reviews/reviews-beside.tsx";
import { attempt } from "../state/calls.ts";
import { changes, isShared, loadChanges, revertFile, whyNoUndo } from "../state/changes.ts";
import { openComment } from "../state/comments.ts";
import { conversations } from "../state/conversations.ts";
import { useStore } from "../state/store.ts";
import { useWorkspace } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { DiffCount, DiffView } from "../ui/diff-view.tsx";
import { formatDay } from "../ui/format.ts";
import { ActionButton, Badge, Loading, Notice } from "../ui/parts.tsx";
import { useTouch } from "../ui/touch.ts";
import { PanelHead } from "./side-panel.tsx";

const words = strings.agent;
const more = strings.files.changes;
const tones = { added: "ok", modified: "plain", deleted: "danger" } as const;

/** Why a file is listed without lines, or null when it has some to show. */
function whyNoLines({ binary, diff, added, removed, status }: FileChange, overview: ChangesOverview): string | null {
  if (binary) return words.binary;
  if (diff) return null;
  if (added + removed > 0) return more.tooLarge;
  return overview.source === "snapshots" && !isShared(overview) && status === "modified" ? words.noDiff : more.noLines;
}

/** Every file the conversation changed, with what changed in it, and why it may not be undone. */
export function ChangesPanel({ conversationId }: { conversationId: string }) {
  const { overview, problem } = useStore(changes);
  const isTouch = useTouch();
  const list = overview?.changes ?? null;
  const why = overview && whyNoUndo(overview);
  const shared = overview !== null && isShared(overview);
  const say = shared ? { action: strings.folders.putBack, title: strings.folders.putBackTitle, text: strings.folders.putBackText } : { action: words.revert, title: words.revertTitle, text: words.revertText };
  const [reverting, setReverting] = useState<FileChange | null>(null);
  // A commit holds what git finds changed, which can be more than this conversation changed. The dialog lists it.
  const workspace = useWorkspace(useStore(conversations, ({ byId }) => byId[conversationId]?.workspaceId));
  const [committing, setCommitting] = useState(false);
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
        {why && <p className="help">{why}</p>}
        {!why && workspace?.held && <p className="help">{strings.folders.heldUndo}</p>}
        {overview?.since && <p className="help">{more.since(formatDay(overview.since))}</p>}
        {overview?.why === "nothing-yet" && <p className="help">{more.nothingYet}</p>}
        {workspace?.git && !workspace.offered && !workspace.held && workspace.git.changed > 0 && <div className="row-actions"><Button small needsServer blocked={workspace.busy ? strings.workspaces.gitBusy : null} onClick={() => setCommitting(true)}>{strings.pulls.commit.action}</Button></div>}
        {workspace && <PullsBeside workspace={workspace} conversationId={conversationId} />}
        <ReviewsBeside conversationId={conversationId} />
        {list && list.length > 0 && <p className="help" role="status">{words.files(list.length)} <DiffCount {...total} /></p>}
        {overview?.changes.some((change) => change.diff) && <p className="help">{strings.comments.help}{!isTouch && ` ${strings.comments.helpKeys}`}</p>}
        {overview?.changes.map((change) => {
          const none = whyNoLines(change, overview);
          return (
            <details key={change.path} className="change" open={overview.changes.length === 1}>
              <summary><code className="change-path">{change.path}</code>{change.status !== "modified" && <Badge tone={tones[change.status]}>{words.statuses[change.status]}</Badge>}{!change.binary && <DiffCount added={change.added} removed={change.removed} />}</summary>
              {none ? <p className="help">{none}</p> : <DiffView diff={change.diff} label={change.path} onPick={(picked) => openComment({ kind: "change", path: change.path, hash: "", ...picked })} />}
              {change.undo && <Button small needsServer onClick={() => setReverting(change)}>{say.action}</Button>}
            </details>
          );
        })}
      </div>
      {committing && workspace && <CommitDialog workspaceId={workspace.id} onClose={() => setCommitting(false)} />}
      {reverting && <ConfirmDialog danger title={say.title} text={say.text(reverting.path, reverting.status)} action={say.action} onClose={() => setReverting(null)} onConfirm={() => void revert(reverting.path)} />}
    </>
  );
}
