import type { Conversation, PanelItem } from "@newharness/protocol";
import { useId, useState } from "react";
import { saveBytes, useHostBlock } from "../host.ts";
import { attempt, call } from "../state/calls.ts";
import { conversations } from "../state/conversations.ts";
import { saveNow } from "../state/item-edits.ts";
import { useChatOf } from "../state/library.ts";
import { deleteItem, goToItem } from "../state/panel.ts";
import { go } from "../state/route.ts";
import { useSharing } from "../state/shares.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { ShareDialog } from "../shares/share-dialog.tsx";
import { strings } from "../strings.ts";
import { Button, useServerBlock } from "../ui/button.tsx";
import { ConfirmDialog, Dialog } from "../ui/dialog.tsx";
import { TextField } from "../ui/field.tsx";
import { MenuItem, Popover } from "../ui/popover.tsx";
import { KeepItemDialog } from "./keep-dialog.tsx";
import { clearEntries, enteredText, entriesSaved } from "./page-store.ts";
import { setPlainEditor, usePlainEditor } from "./plain-editor.ts";
import { TabLink } from "./tab-link.tsx";

const words = strings.items.menu;
const entered = strings.items.entered;
const titleOf = (title: string): string => title || strings.panel.untitled;

/** What can be done with an item beside reading and writing it. `onEditAsText` is there for kinds that are not edited as text otherwise; `editBlock` says why it cannot be now. `version` is an earlier one that is shown. `inList` leaves out what is only about the open item. */
export function ItemMenu({ item, version, onEditAsText, editBlock = null, inList = false, onCleared }: { item: PanelItem; version?: number | undefined; onEditAsText?: (() => void) | undefined; editBlock?: string | null; inList?: boolean; /** The page that is open still holds what was cleared. */ onCleared?: (() => void) | undefined }) {
  const [dialog, setDialog] = useState<"rename" | "keep" | "copy" | "share" | "clear" | "delete" | null>(null);
  const away = useServerBlock();
  const noSaving = useHostBlock("save-file");
  const isPlain = usePlainEditor();
  const title = titleOf(item.title);
  const onClose = (): void => setDialog(null);
  const isIncognito = useStore(conversations, (state) => state.byId[item.conversationId]?.incognito ?? false);
  const chat = useChatOf(item.id);
  const canShare = useSharing() && !isIncognito;
  return (
    <>
      <Popover menu label={words.more(title)} button={{ look: "quiet", icon: "more", small: true, "aria-label": words.more(title), hint: words.more(title) }}>
        {(close) => {
          const then = (action: () => void) => () => { close(); action(); };
          return (
            <>
              {item.type === "slides" && <TabLink params={{ conversationId: item.conversationId, id: item.id, ...(version !== undefined && { version }) }} mode="present" icon="play" hint={words.presentHint} onOpen={close}>{words.present}</TabLink>}
              {chat !== null && <MenuItem icon="out" onSelect={then(() => go({ screen: "conversation", id: chat }))}>{strings.items.library.openChat}</MenuItem>}
              <MenuItem icon="edit" blocked={away} onSelect={then(() => setDialog("rename"))}>{words.rename}</MenuItem>
              {onEditAsText && <MenuItem icon="list" blocked={away ?? editBlock} onSelect={then(onEditAsText)}>{words.asText}</MenuItem>}
              {!inList && <MenuItem checked={isPlain} onSelect={then(() => setPlainEditor(!isPlain))}>{words.plain}</MenuItem>}
              {isIncognito && <MenuItem icon="library" blocked={away} onSelect={then(() => void keepInLibrary(item))}>{strings.items.library.keep}<small>{strings.items.library.keepHint}</small></MenuItem>}
              <MenuItem icon="folder" blocked={away} onSelect={then(() => setDialog("keep"))}>{words.keepIn}</MenuItem>
              <MenuItem icon="copy" blocked={away} onSelect={then(() => setDialog("copy"))}>{words.copyTo}</MenuItem>
              {canShare && <MenuItem icon="people" blocked={away} onSelect={then(() => setDialog("share"))}>{strings.shares.share}</MenuItem>}
              {item.type === "html" && <MenuItem checked={item.dataOpen} blocked={away} onSelect={then(() => void letRead(item))}>{entered.read}<small>{entered.readHint}</small></MenuItem>}
              {item.type === "html" && <MenuItem icon="down" blocked={away ?? noSaving} onSelect={then(() => void saveEntered(item))}>{entered.download}</MenuItem>}
              {item.type === "html" && <MenuItem icon="close" danger blocked={away} onSelect={then(() => setDialog("clear"))}>{entered.clear}</MenuItem>}
              <MenuItem icon="close" danger blocked={away} onSelect={then(() => setDialog("delete"))}>{words.delete}</MenuItem>
            </>
          );
        }}
      </Popover>
      {dialog === "rename" && <RenameDialog item={item} onClose={onClose} />}
      {dialog === "keep" && <KeepItemDialog item={item} onClose={onClose} />}
      {dialog === "copy" && <CopyDialog item={item} onClose={onClose} />}
      {dialog === "share" && <ShareDialog source={{ conversationId: item.conversationId, itemId: item.id, title }} onClose={onClose} />}
      {dialog === "clear" && <ClearDialog item={item} onClose={onClose} onCleared={onCleared} />}
      {dialog === "delete" && <DeleteDialog item={item} onClose={onClose} />}
    </>
  );
}

/** Everything of an incognito chat ends with it, so this makes a copy. */
const keepInLibrary = ({ conversationId, id, title }: PanelItem): Promise<unknown> => attempt(async () => {
  await saveNow(id);
  const made = await call("panel.copyTo", { conversationId, id, to: { place: "library" } });
  showToast("info", strings.items.library.isKept(titleOf(title)), { label: strings.open, run: () => goToItem(made.conversationId, made.id) });
});

function RenameDialog({ item, onClose }: { item: PanelItem; onClose: () => void }) {
  const [title, setTitle] = useState(item.title);
  const rename = async (): Promise<void> => {
    // The new name arrives as it does on every other page. When it fails, the dialog stays with what was entered.
    if (await attempt(() => call("panel.update", { conversationId: item.conversationId, id: item.id, title: title.trim() }))) onClose();
  };
  return (
    <Dialog title={words.renameTitle} onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); if (title.trim()) void rename(); }}>
        <TextField label={words.name} value={title} onChange={setTitle} maxLength={200} autoFocus onFocus={(event) => event.target.select()} />
        <div className="dialog-actions">
          <Button onClick={onClose}>{strings.cancel}</Button>
          <Button type="submit" look="primary" needsServer blocked={title.trim() ? null : strings.passwords.required}>{strings.save}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** The item comes back as it does on every other page. */
const letRead = ({ conversationId, id, dataOpen }: PanelItem): Promise<unknown> => attempt(() => call("panel.update", { conversationId, id, dataOpen: !dataOpen }));
const saveEntered = ({ conversationId, id, title }: PanelItem): Promise<unknown> => attempt(async () => {
  await entriesSaved(id);
  const { buffer } = new TextEncoder().encode(await enteredText(conversationId, id));
  saveBytes(`${titleOf(title)}.json`, "application/json", buffer);
});

function ClearDialog({ item, onClose, onCleared }: { item: PanelItem; onClose: () => void; onCleared: (() => void) | undefined }) {
  const [busy, setBusy] = useState(false);
  const clear = async (): Promise<void> => {
    setBusy(true);
    await attempt(async () => { await clearEntries(item.conversationId, item.id); onCleared?.(); });
    onClose();
  };
  return <ConfirmDialog danger busy={busy} title={entered.clearTitle} text={entered.clearText(titleOf(item.title))} action={entered.clearAction} onClose={onClose} onConfirm={() => void clear()} />;
}

function DeleteDialog({ item, onClose }: { item: PanelItem; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const remove = async (): Promise<void> => {
    setBusy(true);
    await attempt(() => deleteItem(item));
    onClose();
  };
  return <ConfirmDialog danger busy={busy} title={words.deleteTitle} text={words.deleteText(titleOf(item.title), item.versions.length)} action={words.delete} onClose={onClose} onConfirm={() => void remove()} />;
}

const mostShown = 50;
const nameOf = (conversation: Conversation): string => conversation.title || strings.menu.untitled;

function CopyDialog({ item, onClose }: { item: PanelItem; onClose: () => void }) {
  const byId = useStore(conversations, (state) => state.byId);
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const group = useId();
  const looked = search.trim().toLowerCase();
  const others = Object.values(byId).filter((each) => each.id !== item.conversationId && !each.archived).toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const found = others.filter((each) => each.id === chosen || nameOf(each).toLowerCase().includes(looked)).slice(0, mostShown);
  const copy = async (): Promise<void> => {
    setBusy(true);
    const { conversationId, id } = item;
    const target = chosen === null ? undefined : byId[chosen];
    const made = await attempt(async () => {
      await saveNow(id);
      return call("panel.copyTo", { conversationId, id, to: target ? { place: "chat", id: target.id } : { place: "new-chat" } });
    });
    setBusy(false);
    if (!made) return;
    onClose();
    showToast("info", target ? words.copied(nameOf(target)) : words.copiedNew, { label: strings.open, run: () => goToItem(made.conversationId, made.id) });
  };
  const choice = (id: string | null, name: string) => (
    <li key={id ?? "new"}><label className="copy-choice"><input type="radio" name={group} checked={chosen === id} onChange={() => setChosen(id)} /><span>{name}</span></label></li>
  );
  return (
    <Dialog title={words.copyTo} onClose={onClose} unsaved={false}>
      <form className="copy-to" onSubmit={(event) => { event.preventDefault(); if (!busy) void copy(); }}>
        <p>{words.copyHelp}</p>
        {byId[item.conversationId]?.incognito && <p>{words.fromIncognito}</p>}
        {others.length > 8 && <TextField type="search" label={words.search} value={search} onChange={setSearch} />}
        <ul className="copy-places" role="radiogroup" aria-label={words.copyWhere}>
          {choice(null, words.newChat)}
          {found.map((each) => choice(each.id, nameOf(each)))}
        </ul>
        {looked && !found.length && <p className="help" role="status">{words.noChat}</p>}
        <div className="dialog-actions">
          <Button onClick={onClose}>{strings.cancel}</Button>
          <Button type="submit" look="primary" needsServer blocked={busy ? strings.loading : null}>{words.copyAction}</Button>
        </div>
      </form>
    </Dialog>
  );
}
