import type { Conversation } from "@newharness/protocol";
import { useState } from "react";
import { useHostBlock } from "../host.ts";
import { MoveDialog } from "../projects/dialogs.tsx";
import { itemsOfChat, KeepItems, useItemCount } from "../panel/keep-items.tsx";
import { ContinueDialog } from "../agent/continue-dialog.tsx";
import { Icon } from "../ui/icons.tsx";
import { attempt, call } from "../state/calls.ts";
import { dropConversation, updateConversation } from "../state/conversations.ts";
import { go, route, routeAddress } from "../state/route.ts";
import { useFeature } from "../state/server-info.ts";
import { useSharing } from "../state/shares.ts";
import { useStore } from "../state/store.ts";
import { ShareDialog } from "../shares/share-dialog.tsx";
import { strings } from "../strings.ts";
import { Button, useServerBlock } from "../ui/button.tsx";
import { ConfirmDialog, Dialog } from "../ui/dialog.tsx";
import { TextField } from "../ui/field.tsx";
import { formatWhen } from "../ui/format.ts";
import { MenuItem, Popover } from "../ui/popover.tsx";
import { DeleteCopyToo, useCopyToKeep } from "../workspaces/copies.tsx";
import { exportConversation } from "./export.ts";

const words = strings.menu;
const titleOf = (conversation: Conversation): string => conversation.title || words.untitled;

/** One conversation in a list, with its menu. `dated` adds when it was last used. */
export function ConversationRow({ conversation, dated = false }: { conversation: Conversation; dated?: boolean }) {
  const [dialog, setDialog] = useState<"rename" | "delete" | "move" | "agent" | "share" | null>(null);
  const current = useStore(route, (now) => now.screen === "conversation" && now.id === conversation.id);
  const { id, activity, unread } = conversation;
  const title = titleOf(conversation);
  const working = words.activity[activity];
  return (
    <li className="row">
      <a href={routeAddress({ screen: "conversation", id })} aria-current={current ? "page" : undefined} title={title}>
        {conversation.kind === "agent" && <span className="row-kind" title={strings.agent.kind}><Icon name="agent" size={14} /><span className="visually-hidden">{strings.agent.kind}: </span></span>}
        <span className="row-title" dir="auto">{title}</span>
        {dated && <small>{formatWhen(conversation.updatedAt)}</small>}
        {working && <span className={`activity activity-${activity}`} title={working}><span className="visually-hidden">{working}</span></span>}
        {unread && !working && <span className="unread" title={strings.notices.unread}><span className="visually-hidden">{strings.notices.unread}</span></span>}
      </a>
      <RowMenu conversation={conversation} title={title} onRename={() => setDialog("rename")} onDelete={() => setDialog("delete")} onMove={() => setDialog("move")} onContinue={() => setDialog("agent")} onShare={() => setDialog("share")} />
      {dialog === "rename" && <RenameDialog conversation={conversation} onClose={() => setDialog(null)} />}
      {dialog === "agent" && <ContinueDialog conversation={conversation} onClose={() => setDialog(null)} />}
      {dialog === "move" && <MoveDialog conversation={conversation} onClose={() => setDialog(null)} />}
      {dialog === "share" && <ShareDialog source={{ conversationId: id, title }} onClose={() => setDialog(null)} />}
      {dialog === "delete" && <DeleteDialog conversation={conversation} title={title} onClose={() => setDialog(null)} />}
    </li>
  );
}

function RowMenu({ conversation, title, onRename, onDelete, onMove, onContinue, onShare }: { conversation: Conversation; title: string; onRename: () => void; onDelete: () => void; onMove: () => void; onContinue: () => void; onShare: () => void }) {
  const { id, pinned, archived, incognito, projectId } = conversation;
  const away = useServerBlock();
  const hasProjects = useFeature("projects");
  const hasAgent = useFeature("agent");
  const canShare = useSharing();
  const noSaving = useHostBlock("save-file");
  return (
    <Popover menu label={words.more(title)} button={{ look: "quiet", icon: "more", small: true, className: "row-more", "aria-label": words.more(title) }}>
      {(close) => {
        const then = (action: () => unknown) => () => {
          close();
          action();
        };
        if (incognito) return <MenuItem icon="close" danger blocked={away} onSelect={then(onDelete)}>{words.closeIncognito}</MenuItem>;
        return (
          <>
            <MenuItem icon="edit" blocked={away} onSelect={then(onRename)}>{words.rename}</MenuItem>
            {!archived && <MenuItem icon="pin" blocked={away} onSelect={then(() => updateConversation({ id, pinned: !pinned }))}>{pinned ? words.unpin : words.pin}</MenuItem>}
            {hasProjects && <MenuItem icon="folder" blocked={away} onSelect={then(onMove)}>{projectId ? strings.projects.change : strings.projects.move}</MenuItem>}
            {hasAgent && conversation.kind === "chat" && <MenuItem icon="agent" blocked={away} onSelect={then(onContinue)}>{strings.agent.continueItem}</MenuItem>}
            {canShare && <MenuItem icon="people" blocked={away} onSelect={then(onShare)}>{strings.shares.share}</MenuItem>}
            <MenuItem icon="down" blocked={away ?? noSaving} onSelect={then(() => exportConversation(id, "markdown"))}>{words.exportMarkdown}</MenuItem>
            <MenuItem icon="down" blocked={away ?? noSaving} onSelect={then(() => exportConversation(id, "json"))}>{words.exportJson}</MenuItem>
            <MenuItem icon={archived ? "up" : "check"} blocked={away} onSelect={then(() => updateConversation({ id, archived: !archived }))}>{archived ? words.unarchive : words.archive}</MenuItem>
            <MenuItem icon="close" danger blocked={away} onSelect={then(onDelete)}>{words.delete}</MenuItem>
          </>
        );
      }}
    </Popover>
  );
}

function RenameDialog({ conversation, onClose }: { conversation: Conversation; onClose: () => void }) {
  const [title, setTitle] = useState(conversation.title);
  return (
    <Dialog title={words.renameTitle} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (title.trim()) void updateConversation({ id: conversation.id, title: title.trim() }).then(onClose);
        }}
      >
        <TextField label={words.renameLabel} value={title} onChange={setTitle} maxLength={200} autoFocus onFocus={(event) => event.target.select()} />
        <div className="dialog-actions">
          <Button onClick={onClose}>{strings.cancel}</Button>
          <Button type="submit" look="primary" needsServer blocked={title.trim() ? null : strings.passwords.required}>{strings.save}</Button>
        </div>
      </form>
    </Dialog>
  );
}

function DeleteDialog({ conversation, title, onClose }: { conversation: Conversation; title: string; onClose: () => void }) {
  const { id, incognito } = conversation;
  const [busy, setBusy] = useState(false);
  const [keepItems, setKeepItems] = useState(false);
  const copy = useCopyToKeep(id);
  const [both, setBoth] = useState(false);
  const count = useItemCount(!incognito, () => itemsOfChat(id), onClose);
  const remove = async (): Promise<void> => {
    setBusy(true);
    await attempt(async () => {
      await call("conversations.delete", { id, keepItems });
      if (copy && both) await call("workspaces.delete", { id: copy.id });
      const current = route.get();
      if (current.screen === "conversation" && current.id === id) go({ screen: "new" });
      dropConversation(id);
    });
    onClose();
  };
  return (
    <ConfirmDialog danger busy={busy || (!incognito && count === null)} onClose={onClose} onConfirm={() => void remove()} title={incognito ? words.closeIncognitoTitle : words.deleteTitle}
      text={incognito ? words.closeIncognitoText : words.deleteText(title)} action={incognito ? words.closeIncognito : words.delete}>
      {copy && <DeleteCopyToo copy={copy} checked={both} onChange={setBoth} />}
      <KeepItems count={count} checked={keepItems} onChange={setKeepItems} />
    </ConfirmDialog>
  );
}
