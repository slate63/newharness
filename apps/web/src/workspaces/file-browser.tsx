import type { FileEntry, Workspace } from "@newharness/protocol";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Code } from "../code/code.tsx";
import { languageOf } from "../code/languages.ts";
import { pickFiles, useHostBlock } from "../host.ts";
import { PictureView } from "../pictures/picture.tsx";
import { isPage, openPreview } from "../state/previews.ts";
import { useStore } from "../state/store.ts";
import { revealLabel, revealFile, useIsHere } from "../state/this-computer.ts";
import { adding, addFiles, fileClosed, fileLooked, type Place, showEntry, showFolder, useFile, useFileEdit, useFolder, usePlace } from "../state/workfiles.ts";
import { strings } from "../strings.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { formatBytes } from "../ui/format.ts";
import { Icon } from "../ui/icons.tsx";
import { CopyButton, Loading, Notice } from "../ui/parts.tsx";
import { type Acting, ActingDialog, Crumbs, downloadEntry, DropPlace, EntryMenu } from "./file-actions.tsx";
import { FileEditor, SaveActions } from "./file-editor.tsx";
import { inside, nameOf } from "./names.ts";
import "../styles/workfiles.css";

const words = strings.workspaces;
const own = strings.workfiles;
/** The server sends one more than this, so that it shows when there are more. */
const mostShown = 10_000;

/** The files of a workspace, and what a person can do with them. The same on the workspace's own page and beside a conversation. */
export function FileBrowser({ workspace: { id, version, offered, held } }: { workspace: Workspace }) {
  const place = usePlace(id);
  const folder = place?.folder ?? "";
  const file = place?.file ?? null;
  const [acting, setActing] = useState<Acting | null>(null);
  const { value: entries, problem } = useFolder(id, folder, version);
  const names = useMemo(() => new Set(entries?.map((entry) => entry.name)), [entries]);
  const noSaving = useHostBlock("save-file");
  const noPicking = useHostBlock("pick-file");
  const progress = useStore(adding);
  const list = useRef<HTMLDivElement>(null);
  // Only one file at a time can be downloaded from a folder of the server's machine.
  const singly = offered !== undefined || held !== undefined;
  const changeable = !held && (offered?.writable ?? true);
  const noAdding = !changeable ? own.readOnly : progress ? own.addingNow : null;
  const add = async (): Promise<void> => {
    const files = await pickFiles();
    if (files.length > 0) await addFiles(id, folder, files);
  };
  return (
    <div className="files" ref={list}>
      <div className="files-head">
        <Crumbs label={words.files} folder={folder} onOpen={(next) => showFolder(id, next)} />
        <div className="files-actions">
          {changeable && <Button small needsServer onClick={() => setActing({ what: "new-file", folder, names })}>{own.newFile}</Button>}
          {changeable && <Button small needsServer onClick={() => setActing({ what: "new-folder", folder, names })}>{own.newFolder}</Button>}
          {changeable && <Button small needsServer blocked={noAdding ?? noPicking} onClick={() => void add()}>{own.add}</Button>}
          {changeable && <Button small look="quiet" needsServer onClick={() => setActing({ what: "deleted", folder, names })}>{own.deletedFiles}</Button>}
          {!singly && <Button small icon="down" needsServer blocked={noSaving} onClick={() => setActing({ what: "download", entry: { name: nameOf(folder), path: folder, kind: "folder", bytes: 0 }, names })}>{folder === "" ? words.downloadAll : strings.files.sizes.downloadFolder}</Button>}
        </div>
      </div>
      {!changeable && <p className="help">{held ? strings.folders.viewOnly(held.deviceName) : own.readOnly}</p>}
      {progress && <p className="help" role="status">{own.adding(progress.done, progress.of)}</p>}
      {acting && <ActingDialog key={acting.what} id={id} acting={acting} onAct={setActing} onClose={() => setActing(null)} />}
      <DropPlace folder={folder} blocked={noAdding} onFiles={(to, files, folders) => void addFiles(id, to, files, folders)}>
        {problem ? <Notice tone="error">{problem}</Notice> : !entries ? <Loading /> : entries.length === 0 ? <p className="empty">{words.emptyHere}</p>
          : <Rows key={folder} id={id} entries={entries} chosen={file} names={names} singly={singly} changeable={changeable} onAct={setActing} />}
      </DropPlace>
      {file !== null && <FileView key={file} id={id} path={file} place={place} version={version} blocked={noSaving} onClose={() => showFolder(id, folder)} onHistory={() => setActing({ what: "history", entry: { name: nameOf(file), path: file, kind: "file", bytes: 0 }, names })} />}
    </div>
  );
}

/** Drawn anew only when something in it is another, because there can be thousands. */
const Rows = memo(function Rows({ id, entries, chosen, names, singly, changeable, onAct }: {
  id: string; entries: FileEntry[]; chosen: string | null; names: ReadonlySet<string>; singly: boolean; changeable: boolean; onAct: (acting: Acting) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  const shown = useMemo(() => (entries.length > mostShown ? entries.slice(0, mostShown) : entries), [entries]);
  // The row that had the focus is gone with its file.
  const keepFocus = (): void => list.current?.closest<HTMLElement>(".file-place")?.focus({ preventScroll: true });
  return (
    <>
      <ul className="file-list" ref={list}>
        {shown.map((entry) => <Row key={entry.path} {...{ id, entry, names, singly, changeable, onAct }} isChosen={entry.path === chosen} onGone={keepFocus} />)}
      </ul>
      {entries.length > mostShown && <p className="help">{own.most}</p>}
    </>
  );
});

function Row({ id, entry, isChosen, names, singly, changeable, onAct, onGone }: {
  id: string; entry: FileEntry; isChosen: boolean; names: ReadonlySet<string>; singly: boolean; changeable: boolean; onAct: (acting: Acting) => void; onGone: () => void;
}) {
  const { kind, name, path, bytes } = entry;
  const open = (): void => (kind === "folder" ? showFolder(id, path) : showEntry(id, path));
  const inner = (
    <>
      <Icon name={kind === "folder" ? "folder" : kind === "link" ? "out" : "skill"} size={16} />
      <span className="file-name">{name}</span>
      <small>{kind === "file" ? formatBytes(bytes) : words[kind]}</small>
    </>
  );
  return (
    <li data-folder={kind === "folder" ? path : undefined}>
      {kind === "link" ? <span className="file-entry" title={own.linkHelp}>{inner}</span> : <button type="button" className="file-entry" aria-current={isChosen ? "true" : undefined} onClick={open}>{inner}</button>}
      <EntryMenu id={id} entry={entry} singly={singly} changeable={changeable} onOpen={open} onAct={(what) => onAct({ what, entry, names })} onGone={onGone} />
    </li>
  );
}

/** One file. Text that may be changed is in an editor at once. The place says which line to look at first. */
function FileView({ id, path, place, version, blocked, onClose, onHistory }: { id: string; path: string; place: Place | null; version: number; blocked: string | null; onClose: () => void; onHistory: () => void }) {
  const view = useRef<HTMLElement>(null);
  const mark = useRef<HTMLSpanElement>(null);
  const line = place?.line ?? null;
  const [asks, setAsks] = useState(0);
  const loaded = useFile(id, path, version + asks);
  const { value: file, problem, looked } = loaded;
  const edit = useFileEdit(id, path);
  const isOnThisComputer = useIsHere(id);
  useEffect(() => { if (loaded.asked > 0) fileLooked(id, path, loaded); }, [id, path, loaded]);
  useEffect(() => () => fileClosed(id, path), [id, path]);
  const isThere = file !== null || problem !== null;
  // Below a long list nobody would see that it opened.
  useEffect(() => { if (isThere) (mark.current ?? view.current)?.scrollIntoView({ block: line === null ? "nearest" : "center" }); }, [isThere, line]);
  return (
    <section className="file-view" aria-label={path} ref={view}>
      <header>
        <code className="full-address">{path}</code>
        {file && <small>{formatBytes(file.bytes)}</small>}
        <span className="item-actions">
          {edit && <SaveActions edit={edit} />}
          {file && isPage(path) && <Button small icon="play" needsServer onClick={() => void openPreview(id, path)}>{strings.previews.open}</Button>}
          {isOnThisComputer && <Button small icon="folder" onClick={() => void revealFile(id, inside(path))}>{revealLabel()}</Button>}
          {(edit || file?.text != null) && <CopyButton iconOnly small text={edit?.text ?? file?.text ?? ""} />}
          {file && <IconButton small icon="down" label={words.download} needsServer blocked={blocked} onClick={() => downloadEntry(id, path)} />}
          <IconButton small icon="close" label={words.closeFile} onClick={onClose} />
        </span>
      </header>
      {file?.picture && <div className="picture-place"><PictureView of={{ workspaceId: id, path }} name={nameOf(inside(path))} picture={file.picture} bytes={file.bytes} version={String(looked)} height={file.text === null ? 480 : 240} /></div>}
      {edit ? <FileEditor edit={edit} place={place} onStale={() => setAsks((count) => count + 1)} /> : problem ? <Notice tone="error" action={<Button small needsServer onClick={onHistory}>{own.history}</Button>}>{problem}</Notice> : !file || file.editable ? <Loading /> : (
        <>
          {file.text === null ? !file.picture && <p className="empty">{file.why ?? words.binary}</p> : (
            <>
              {file.why && <p className="help file-why">{file.why}</p>}
              <pre className="subject" tabIndex={0}>{line !== null && <span ref={mark} className="file-line" style={{ top: `calc(${line - 1} * 1lh + 0.6rem)` }} />}<code><Code text={file.text} language={languageOf(path)} /></code></pre>
            </>
          )}
        </>
      )}
    </section>
  );
}
