import type { Conversation, PanelItem } from "@newharness/protocol";
import { useEffect, useId, useState } from "react";
import { useHostBlock } from "../host.ts";
import { attempt, call, explain } from "../state/calls.ts";
import { conversations } from "../state/conversations.ts";
import { saveNow } from "../state/item-edits.ts";
import { deleteItem, goToItem } from "../state/panel.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { Button, useServerBlock } from "../ui/button.tsx";
import { ConfirmDialog, Dialog } from "../ui/dialog.tsx";
import { TextField } from "../ui/field.tsx";
import { Icon } from "../ui/icons.tsx";
import { MenuItem, Popover } from "../ui/popover.tsx";
import { useDark } from "../ui/theme.ts";
import { KeepItemDialog } from "./keep-dialog.tsx";
import { setPlainEditor, usePlainEditor } from "./plain-editor.ts";

const words = strings.items.menu;
const titleOf = (title: string): string => title || strings.panel.untitled;

/** What can be done with an item beside reading and writing it. `onEditAsText` is there for kinds that are not edited as text otherwise; `editBlock` says why it cannot be now. `version` is an earlier one that is shown. */
export function ItemMenu({ item, version, onEditAsText, editBlock = null }: { item: PanelItem; version?: number | undefined; onEditAsText?: (() => void) | undefined; editBlock?: string | null }) {
  const [dialog, setDialog] = useState<"rename" | "keep" | "copy" | "delete" | null>(null);
  const away = useServerBlock();
  const isPlain = usePlainEditor();
  const title = titleOf(item.title);
  const onClose = (): void => setDialog(null);
  return (
    <>
      <Popover menu label={words.more(title)} button={{ look: "quiet", icon: "more", small: true, "aria-label": words.more(title), hint: words.more(title) }}>
        {(close) => {
          const then = (action: () => void) => () => { close(); action(); };
          return (
            <>
              {item.type === "slides" && <PresentLink item={item} version={version} away={away} onOpen={close} />}
              <MenuItem icon="edit" blocked={away} onSelect={then(() => setDialog("rename"))}>{words.rename}</MenuItem>
              {onEditAsText && <MenuItem icon="list" blocked={away ?? editBlock} onSelect={then(onEditAsText)}>{words.asText}</MenuItem>}
              <MenuItem checked={isPlain} onSelect={then(() => setPlainEditor(!isPlain))}>{words.plain}</MenuItem>
              <MenuItem icon="folder" blocked={away} onSelect={then(() => setDialog("keep"))}>{words.keepIn}</MenuItem>
              <MenuItem icon="copy" blocked={away} onSelect={then(() => setDialog("copy"))}>{words.copyTo}</MenuItem>
              <MenuItem icon="close" danger blocked={away} onSelect={then(() => setDialog("delete"))}>{words.delete}</MenuItem>
            </>
          );
        }}
      </Popover>
      {dialog === "rename" && <RenameDialog item={item} onClose={onClose} />}
      {dialog === "keep" && <KeepItemDialog item={item} onClose={onClose} />}
      {dialog === "copy" && <CopyDialog item={item} onClose={onClose} />}
      {dialog === "delete" && <DeleteDialog item={item} onClose={onClose} />}
    </>
  );
}

/** A real link, so that every browser lets it open a tab. Its address works for a short while only, so each opening of the menu asks for a new one. */
function PresentLink({ item, version, away, onOpen }: { item: PanelItem; version: number | undefined; away: string | null; onOpen: () => void }) {
  const { conversationId, id } = item;
  const theme = useDark() ? "dark" : "light";
  const noTab = useHostBlock("open-browser");
  const [url, setUrl] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let isWanted = true;
    // What was just typed belongs to the talk.
    saveNow(id).then(() => call("panel.frame", { conversationId, id, theme, mode: "present", ...(version !== undefined && { version }) })).then((found) => { if (isWanted) { setUrl(found.url); setProblem(null); } }, (error: unknown) => { if (isWanted) setProblem(explain(error)); });
    return () => { isWanted = false; };
  }, [conversationId, id, version, theme]);
  const block = noTab ?? away ?? problem;
  const address = block === null && url !== null ? url : undefined;
  return (
    <a
      className="menu-item" role="menuitem" tabIndex={-1} aria-disabled={address === undefined || undefined} href={address} target="_blank" rel="noopener noreferrer" onClick={onOpen}
      onKeyDown={(event) => { if (event.key === " ") { event.preventDefault(); event.currentTarget.click(); } }}
    >
      <Icon name="play" size={16} /><span className="menu-text">{words.present}<small>{block ?? words.presentHint}</small></span>
    </a>
  );
}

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
