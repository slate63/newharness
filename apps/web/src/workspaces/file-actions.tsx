import type { FileAct, FileEntry } from "@newharness/protocol";
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { saveTicket, useHostBlock } from "../host.ts";
import { attempt, call, explain } from "../state/calls.ts";
import { isPage, openPreview } from "../state/previews.ts";
import { useStore } from "../state/store.ts";
import { type Done, makeFile, makeFolder, moveEntry, question, removeEntry, undoAct, useFolder } from "../state/workfiles.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog, Dialog } from "../ui/dialog.tsx";
import { TextField } from "../ui/field.tsx";
import { formatWhen } from "../ui/format.ts";
import { Icon } from "../ui/icons.tsx";
import { ActionButton, Loading, Notice } from "../ui/parts.tsx";
import { MenuItem, Popover } from "../ui/popover.tsx";
import { DownloadDialog } from "./download-dialog.tsx";
import { crumbs, folderOf, isBelow, joined, nameOf } from "./names.ts";
import "../styles/workfiles.css";

const words = strings.workfiles;

/** Whatever has to be answered before a change to a file, wherever it was begun. */
export function FileQuestion() {
  const open = useStore(question);
  return open && <ConfirmDialog key={open.title + open.text} title={open.title} text={open.text} action={open.action} cancel={open.cancel} danger={open.danger} needsServer={open.needsServer ?? true} onClose={() => open.answer(false)} onConfirm={() => open.answer(true)} />;
}

/** What was chosen for a file or folder and needs more than a click. `folder` is the one that is open. */
export type Acting = { what: "new-file" | "new-folder" | "deleted"; folder: string; names: ReadonlySet<string> } | { what: "rename" | "move" | "history" | "download"; entry: FileEntry; names: ReadonlySet<string> };

export function ActingDialog({ id, acting, onAct, onClose }: { id: string; acting: Acting; onAct: (next: Acting) => void; onClose: () => void }) {
  switch (acting.what) {
    case "new-file": return <NameDialog title={words.newFile} action={words.create} names={acting.names} onName={(name) => makeFile(id, joined(acting.folder, name))} onClose={onClose} />;
    case "new-folder": return <NameDialog title={words.newFolder} action={words.create} names={acting.names} taken={words.folderExists} onName={async (name) => { await makeFolder(id, joined(acting.folder, name)); return "done"; }} onClose={onClose} />;
    case "rename": {
      const { path, name } = acting.entry;
      return <NameDialog title={words.renameTitle(name)} action={words.rename} start={name} names={acting.names} onName={(next) => (next === name ? Promise.resolve("done") : moveEntry(id, path, joined(folderOf(path), next), "rename"))} onClose={onClose} />;
    }
    case "move": return <MoveDialog id={id} entry={acting.entry} onClose={onClose} />;
    case "history": return <HistoryDialog id={id} path={acting.entry.path} onClose={onClose} />;
    case "download": return <DownloadDialog id={id} path={acting.entry.path} onClose={onClose} />;
    case "deleted": return <DeletedDialog folder={acting.folder} onPath={(path) => onAct({ what: "history", entry: { name: nameOf(path), path, kind: "file", bytes: 0 }, names: acting.names })} onClose={onClose} />;
  }
}

/** Asks for one name. `names` are those that are taken in the folder; the server has the last word. */
function NameDialog({ title, action, start = "", names, taken = words.fileExists, onName, onClose }: {
  title: string; action: string; start?: string; names: ReadonlySet<string>; taken?: string; onName: (name: string) => Promise<Done>; onClose: () => void;
}) {
  const [name, setName] = useState(start);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const given = name.trim();
  const save = async (): Promise<void> => {
    if (given === "" || busy) return;
    if (given.includes("/") || given === "." || given === "..") return setProblem(words.nameWrong);
    if (given !== start && names.has(given)) return setProblem(taken);
    setBusy(true);
    setProblem(null);
    const done = await attempt(() => onName(given), setProblem);
    setBusy(false);
    if (done === "exists") setProblem(words.fileExists);
    if (done === "done") onClose();
  };
  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <TextField
          label={words.name} value={name} problem={problem} onChange={(next) => { setName(next); setProblem(null); }} maxLength={255} autoFocus autoComplete="off" autoCapitalize="off" spellCheck={false}
          // What the kind of the file is stays, unless the person means it.
          onFocus={({ target }) => target.setSelectionRange(0, start.lastIndexOf(".") > 0 ? start.lastIndexOf(".") : start.length)}
        />
        <div className="dialog-actions">
          <Button onClick={onClose}>{strings.cancel}</Button>
          <Button type="submit" look="primary" needsServer blocked={given === "" ? strings.passwords.required : busy ? strings.loading : null}>{action}</Button>
        </div>
      </form>
    </Dialog>
  );
}

export function Crumbs({ label, folder, onOpen }: { label: string; folder: string; onOpen: (folder: string) => void }) {
  return (
    <nav className="crumbs" aria-label={label}>
      <Button look="quiet" small onClick={() => onOpen("")}>{strings.workspaces.root}</Button>
      {crumbs(folder).map((crumb) => <span key={crumb.path}>/<Button look="quiet" small onClick={() => onOpen(crumb.path)}>{crumb.name}</Button></span>)}
    </nav>
  );
}

function MoveDialog({ id, entry: { path, name }, onClose }: { id: string; entry: FileEntry; onClose: () => void }) {
  const [folder, setFolder] = useState(folderOf(path));
  const [refused, setRefused] = useState<string | null>(null);
  const { value, problem } = useFolder(id, folder, 0);
  // A folder cannot go into itself.
  const folders = value?.filter((entry) => entry.kind === "folder" && !isBelow(entry.path, path));
  const open = (next: string): void => { setFolder(next); setRefused(null); };
  const move = async (): Promise<void> => {
    const done = await attempt(() => moveEntry(id, path, joined(folder, name), "move"), setRefused);
    if (done === "exists") setRefused(words.fileExists);
    if (done === "done") onClose();
  };
  return (
    <Dialog title={words.moveTitle(name)} onClose={onClose}>
      <Crumbs label={words.chooseFolder} folder={folder} onOpen={open} />
      {problem ? <Notice tone="error">{problem}</Notice> : !folders ? <Loading /> : folders.length === 0 ? <p className="empty">{words.noFolders}</p> : (
        <ul className="file-list" aria-label={words.chooseFolder}>
          {folders.map((entry) => <li key={entry.path}><button type="button" className="file-entry" onClick={() => open(entry.path)}><Icon name="folder" size={16} /><span className="file-name">{entry.name}</span></button></li>)}
        </ul>
      )}
      {refused && <Notice tone="error">{refused}</Notice>}
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" blocked={folder === folderOf(path) ? words.isHere : problem} action={move}>{words.moveHere}</ActionButton>
      </div>
    </Dialog>
  );
}

/** A deleted file stands in no list, so its history is found by its name. */
function DeletedDialog({ folder, onPath, onClose }: { folder: string; onPath: (path: string) => void; onClose: () => void }) {
  const [name, setName] = useState("");
  const given = name.trim().replace(/^\/+|\/+$/g, "");
  return (
    <Dialog title={words.deletedFiles} onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); if (given !== "") onPath(joined(folder, given)); }}>
        <p>{words.deletedLead(folder || strings.workspaces.root)}</p>
        <TextField label={words.name} value={name} onChange={setName} maxLength={900} autoFocus autoComplete="off" autoCapitalize="off" spellCheck={false} />
        <div className="dialog-actions">
          <Button onClick={onClose}>{strings.cancel}</Button>
          <Button type="submit" look="primary" needsServer blocked={given === "" ? strings.passwords.required : null}>{words.showHistory}</Button>
        </div>
      </form>
    </Dialog>
  );
}

function HistoryDialog({ id, path, onClose }: { id: string; path: string; onClose: () => void }) {
  const [acts, setActs] = useState<FileAct[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let wanted = true;
    call("workspaces.fileHistory", { id, path }).then((found) => { if (wanted) setActs(found); }, (error: unknown) => { if (wanted) setProblem(explain(error)); });
    return () => { wanted = false; };
  }, [id, path]);
  const undo = async (act: string): Promise<void> => {
    setProblem(null);
    if (await attempt(() => undoAct(id, act), setProblem)) onClose();
  };
  return (
    <Dialog title={words.historyTitle(nameOf(path))} onClose={onClose}>
      <p className="help"><code className="full-address">{path}</code></p>
      {problem && <Notice tone="error">{problem}</Notice>}
      {!acts ? !problem && <Loading /> : acts.length === 0 ? <p className="empty">{words.noHistory}</p> : (
        <>
          <p className="help">{words.keptFor}</p>
          <ul className="file-acts">
            {acts.map(({ act, at, by, what, undoable }) => (
              <li key={act}>
                <span>{words.acts[what]} {words.by[by]} <small>{formatWhen(at)}</small></span>
                {undoable ? <ActionButton small action={() => undo(act)}>{words.undo}</ActionButton> : <small>{words.notKept}</small>}
              </li>
            ))}
          </ul>
        </>
      )}
    </Dialog>
  );
}

export const downloadEntry = (id: string, path: string): void => void attempt(async () => saveTicket((await call("workspaces.download", { id, path })).ticket));

/** `singly`: only one file at a time can be downloaded here. `changeable` is off where files are only for reading. */
export function EntryMenu({ id, entry, singly, changeable, onOpen, onAct, onGone }: {
  id: string; entry: FileEntry; singly: boolean; changeable: boolean; onOpen: () => void; onAct: (what: "rename" | "move" | "history" | "download") => void; onGone: () => void;
}) {
  const noSaving = useHostBlock("save-file");
  const { name, path, kind } = entry;
  const remove = async (): Promise<void> => { if ((await attempt(() => removeEntry(id, entry))) === "done") onGone(); };
  return (
    <Popover menu label={words.actions(name)} button={{ look: "quiet", icon: "more", small: true, className: "file-more", "aria-label": words.actions(name) }}>
      {(close) => {
        const then = (action: () => void) => (): void => { close(); action(); };
        const mayChange = changeable && kind !== "link";
        return (
          <>
            {kind !== "link" && <MenuItem icon={kind === "folder" ? "folder" : "skill"} onSelect={then(onOpen)}>{words.open}</MenuItem>}
            {kind === "file" && isPage(path) && <MenuItem icon="play" onSelect={then(() => void openPreview(id, path))}>{strings.previews.open}</MenuItem>}
            {mayChange && <MenuItem icon="edit" onSelect={then(() => onAct("rename"))}>{words.rename}</MenuItem>}
            {mayChange && <MenuItem icon="chevronRight" onSelect={then(() => onAct("move"))}>{words.move}</MenuItem>}
            <MenuItem icon="clock" onSelect={then(() => onAct("history"))}>{words.history}</MenuItem>
            {(kind === "file" || (kind === "folder" && !singly)) && <MenuItem icon="down" blocked={noSaving} onSelect={then(() => (kind === "file" ? downloadEntry(id, path) : onAct("download")))}>{words.download}</MenuItem>}
            {mayChange && <MenuItem danger icon="close" onSelect={then(() => void remove())}>{words.remove}</MenuItem>}
          </>
        );
      }}
    </Popover>
  );
}

/** Takes files that are dropped: onto a row with `data-folder` for that folder, and anywhere else for the open one. */
export function DropPlace({ folder, blocked, onFiles, children }: { folder: string; blocked: string | null; onFiles: (folder: string, files: File[], folders: string[]) => void; children: ReactNode }) {
  const place = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState<string | null>(null);
  const carriesFiles = (event: DragEvent): boolean => event.dataTransfer.types.includes("Files");
  const folderAt = (event: DragEvent): string => (event.target instanceof Element ? event.target.closest<HTMLElement>("[data-folder]")?.dataset.folder : undefined) ?? folder;
  useEffect(() => {
    for (const row of place.current?.querySelectorAll<HTMLElement>("[data-folder]") ?? []) row.classList.toggle("file-over", row.dataset.folder === over);
  }, [over]);
  return (
    <div
      ref={place} className={over === folder ? "file-place file-over" : "file-place"} tabIndex={-1}
      onDragOver={(event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = blocked ? "none" : "copy";
        setOver(folderAt(event));
      }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(null); }}
      onDrop={(event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        setOver(null);
        if (blocked) return;
        // Of a folder the browser gives something that looks like a file and cannot be read.
        const folders = [...event.dataTransfer.items].flatMap((item) => { const entry = item.webkitGetAsEntry?.(); return entry?.isDirectory ? [entry.name] : []; });
        onFiles(folderAt(event), [...event.dataTransfer.files].filter(({ name }) => !folders.includes(name)), folders);
      }}
    >
      {children}
      {over !== null && <p className="file-drop-note">{blocked ?? words.dropHere(over || strings.workspaces.root)}</p>}
    </div>
  );
}
