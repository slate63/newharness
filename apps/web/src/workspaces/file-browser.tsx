import type { FileEntry, Result } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { Code } from "../code/code.tsx";
import { languageOf } from "../code/languages.ts";
import { saveTicket, useHostBlock } from "../host.ts";
import { PictureView } from "../pictures/picture.tsx";
import { attempt, call, explain } from "../state/calls.ts";
import { strings } from "../strings.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { formatBytes } from "../ui/format.ts";
import { Icon } from "../ui/icons.tsx";
import { CopyButton, Loading, Notice } from "../ui/parts.tsx";
import { DownloadDialog } from "./download-dialog.tsx";
import { crumbs } from "./names.ts";

const words = strings.workspaces;

/** Looks around in a workspace. `version` changes when its files may have; `singly` leaves only one file at a time to download. */
export function FileBrowser({ id, version, singly = false }: { id: string; version: number; singly?: boolean }) {
  const [folder, setFolder] = useState("");
  const [file, setFile] = useState<string | null>(null);
  const noSaving = useHostBlock("save-file");
  const [packing, setPacking] = useState(false);
  const download = (path: string): void => void attempt(async () => saveTicket((await call("workspaces.download", { id, path })).ticket));
  const open = (path: string): void => {
    // Entries say where they are from the top of the workspace, which is "" here.
    setFolder(path.replace(/^\/workspace(\/|$)/, ""));
    setFile(null);
  };
  return (
    <div className="files">
      <div className="files-head">
        <nav aria-label={words.files}>
          <Button look="quiet" small onClick={() => open("")}>{words.root}</Button>
          {crumbs(folder).map((crumb) => <span key={crumb.path}>/<Button look="quiet" small onClick={() => open(crumb.path)}>{crumb.name}</Button></span>)}
        </nav>
        {!singly && <Button small icon="down" needsServer blocked={noSaving} onClick={() => setPacking(true)}>{folder === "" ? words.downloadAll : strings.files.sizes.downloadFolder}</Button>}
      </div>
      {packing && <DownloadDialog id={id} path={folder} onClose={() => setPacking(false)} />}
      <Folder key={folder} id={id} path={folder} version={version} chosen={file} onOpen={(entry) => (entry.kind === "folder" ? open(entry.path) : setFile(entry.path))} />
      {file !== null && <FileView key={file} id={id} path={file} version={version} onDownload={() => download(file)} blocked={noSaving} onClose={() => setFile(null)} />}
    </div>
  );
}

function Folder({ id, path, version, chosen, onOpen }: { id: string; path: string; version: number; chosen: string | null; onOpen: (entry: FileEntry) => void }) {
  const [state, setState] = useState<{ entries: FileEntry[] | null; problem: string | null }>({ entries: null, problem: null });
  useEffect(() => {
    let wanted = true;
    call("workspaces.files", { id, path }).then((entries) => wanted && setState({ entries, problem: null }), (error: unknown) => wanted && setState({ entries: null, problem: explain(error) }));
    return () => {
      wanted = false;
    };
  }, [id, path, version]);
  if (state.problem) return <Notice tone="error">{state.problem}</Notice>;
  if (!state.entries) return <Loading />;
  if (state.entries.length === 0) return <p className="empty">{words.emptyHere}</p>;
  const sorted = state.entries.toSorted((a, b) => Number(b.kind === "folder") - Number(a.kind === "folder") || a.name.localeCompare(b.name));
  return (
    <ul className="file-list">
      {sorted.map((entry) => (
        <li key={entry.path}>
          <button type="button" className="file-entry" aria-current={entry.path === chosen ? "true" : undefined} onClick={() => onOpen(entry)}>
            <Icon name={entry.kind === "folder" ? "folder" : entry.kind === "link" ? "link" : "skill"} size={16} />
            <span className="file-name">{entry.name}</span>
            <small>{entry.kind === "file" ? formatBytes(entry.bytes) : words[entry.kind]}</small>
          </button>
        </li>
      ))}
    </ul>
  );
}

function FileView({ id, path, version, blocked, onDownload, onClose }: { id: string; path: string; version: number; blocked: string | null; onDownload: () => void; onClose: () => void }) {
  const [state, setState] = useState<{ file: Result<"workspaces.file"> | null; problem: string | null; /** Commands change files without a word, so each look is a new one. */ looked: number }>({ file: null, problem: null, looked: 0 });
  useEffect(() => {
    let wanted = true;
    call("workspaces.file", { id, path }).then((file) => wanted && setState({ file, problem: null, looked: Date.now() }), (error: unknown) => wanted && setState({ file: null, problem: explain(error), looked: 0 }));
    return () => {
      wanted = false;
    };
  }, [id, path, version]);
  const { file } = state;
  return (
    <section className="file-view" aria-label={path}>
      <header>
        <code className="full-address">{path}</code>
        {state.file && <small>{formatBytes(state.file.bytes)}</small>}
        <span className="item-actions">
          {state.file?.text != null && <CopyButton iconOnly small text={state.file.text} />}
          <IconButton small icon="down" label={words.download} needsServer blocked={blocked} onClick={onDownload} />
          <IconButton small icon="close" label={words.closeFile} onClick={onClose} />
        </span>
      </header>
      {!state.problem && file?.picture && <div className="picture-place"><PictureView of={{ workspaceId: id, path }} name={path.split("/").at(-1) ?? path} picture={file.picture} bytes={file.bytes} version={String(state.looked)} height={file.text === null ? 480 : 240} /></div>}
      {state.problem ? <Notice tone="error">{state.problem}</Notice> : !file ? <Loading /> : file.text !== null ? <pre className="subject" tabIndex={0}><code><Code text={file.text} language={languageOf(path)} /></code></pre> : !file.picture && <p className="empty">{file.why ?? words.binary}</p>}
    </section>
  );
}
