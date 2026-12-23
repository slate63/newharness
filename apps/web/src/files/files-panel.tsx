import type { MadeFile, Result } from "@newharness/protocol";
import { useEffect, useRef, useState } from "react";
import { Code } from "../code/code.tsx";
import { languageOf } from "../code/languages.ts";
import { useHostBlock } from "../host.ts";
import { PanelHead } from "../panel/side-panel.tsx";
import { PictureView } from "../pictures/picture.tsx";
import { call, explain } from "../state/calls.ts";
import { conversations } from "../state/conversations.ts";
import { downloadFile, files, loadFiles, showFile } from "../state/files.ts";
import { useStore } from "../state/store.ts";
import { closePanel } from "../state/view.ts";
import { strings } from "../strings.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { formatBytes, formatWhen } from "../ui/format.ts";
import { useNarrow } from "../ui/narrow.ts";
import { Icon } from "../ui/icons.tsx";
import { ActionButton, CopyButton, Loading, Notice } from "../ui/parts.tsx";
import { AttachButton } from "./file-cards.tsx";
import { KeepDialog } from "./keep-dialog.tsx";
import "../styles/files.css";

const words = strings.files;

/** What steps of the conversation made and tools handed over: the list, or one of them. */
export function FilesPanel({ conversationId }: { conversationId: string }) {
  const { list, shown } = useStore(files);
  const [keeping, setKeeping] = useState<MadeFile | null>(null);
  // A command in the background tells nobody of its files, so they are looked for when the panel opens.
  useEffect(() => void loadFiles(conversationId), [conversationId]);
  const file = shown === null ? undefined : list?.find((each) => each.id === shown);
  return (
    <>
      {file ? <OneFile key={file.id} file={file} onKeep={() => setKeeping(file)} /> : <List conversationId={conversationId} onKeep={setKeeping} />}
      {keeping && <KeepDialog file={keeping} onClose={() => setKeeping(null)} />}
    </>
  );
}

function List({ conversationId, onKeep }: { conversationId: string; onKeep: (file: MadeFile) => void }) {
  const { list, bytes, more, problem } = useStore(files);
  const conversation = useStore(conversations, (state) => state.byId[conversationId]);
  const noSaving = useHostBlock("save-file");
  const present = list?.filter((file) => !file.gone).length ?? 0;
  const stays = conversation?.kind === "agent" ? words.stayInWorkspace : conversation?.incognito ? words.goWhenClosed : words.goWithChat;
  return (
    <>
      <PanelHead>
        <h2>{words.title}</h2>
        {present > 0 && <Button small icon="down" needsServer blocked={noSaving} onClick={() => downloadFile(conversationId)}>{words.downloadAll}</Button>}
      </PanelHead>
      <div className="panel-body made">
        {problem && <Notice tone="error" action={<ActionButton small action={() => loadFiles(conversationId)}>{strings.retry}</ActionButton>}>{problem}</Notice>}
        {!list && !problem && <Loading />}
        {list?.length === 0 && <p className="empty">{words.none}</p>}
        {list && list.length > 0 && (
          <>
            <p className="help"><span role="status">{words.count(present)}, {formatBytes(bytes)}.</span> {more && words.newest} {stays}</p>
            <ul aria-label={words.title}>{list.map((file) => <Row key={file.id} file={file} noSaving={noSaving} onKeep={() => onKeep(file)} />)}</ul>
          </>
        )}
      </div>
    </>
  );
}

/** The folders below the one that the conversation has, which tell files of the same name apart. */
const folderOf = (file: MadeFile): string => file.path.split("/").slice(2, -1).join("/");

function Row({ file, noSaving, onKeep }: { file: MadeFile; noSaving: string | null; onKeep: () => void }) {
  const { id, conversationId, name, bytes, changedAt, gone, picture } = file;
  const mark = <Icon name="skill" />;
  const folder = folderOf(file);
  return (
    <li className="made-row">
      <div className="made-row-mark">{!gone && picture ? <PictureView of={{ conversationId, fileId: id }} name={name} picture={picture} bytes={bytes} version={changedAt} height={40} instead={mark} /> : mark}</div>
      <div className="made-row-text">
        {gone ? <strong><bdi>{name}</bdi></strong> : <button type="button" className="link-button" onClick={() => showFile(id)}><bdi>{name}</bdi></button>}
        <p className="help">{folder && <><bdi>{folder}</bdi>, </>}{gone ? words.gone : `${formatBytes(bytes)}, ${formatWhen(changedAt)}`}</p>
      </div>
      {!gone && (
        <div className="made-row-actions">
          <Button small needsServer aria-label={words.of(words.keep, name)} onClick={onKeep}>{words.keep}</Button>
          <Button small needsServer blocked={noSaving} aria-label={words.of(words.download, name)} onClick={() => downloadFile(conversationId, id)}>{words.download}</Button>
        </div>
      )}
    </li>
  );
}

function OneFile({ file, onKeep }: { file: MadeFile; onKeep: () => void }) {
  const { id, conversationId, name, bytes, changedAt, gone, picture, mediaType } = file;
  const back = useRef<HTMLButtonElement>(null);
  const narrow = useNarrow();
  const noSaving = useHostBlock("save-file");
  const [state, setState] = useState<{ content: Result<"files.text"> | null; problem: string | null }>({ content: null, problem: null });
  useEffect(() => {
    // The entry that was pressed in the list is gone with it.
    if (document.activeElement === document.body) back.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (gone) return undefined;
    let wanted = true;
    call("files.text", { conversationId, id }).then((content) => wanted && setState({ content, problem: null }), (error: unknown) => wanted && setState({ content: null, problem: explain(error) }));
    return () => { wanted = false; };
  }, [conversationId, id, gone, changedAt]);
  const { content, problem } = state;
  // A file that is called a picture and has no readable beginning gets the words for a damaged one.
  const isPicture = picture !== null || (content?.text === null && mediaType.startsWith("image/"));
  return (
    <>
      <PanelHead><IconButton ref={back} icon="chevronLeft" label={words.back} onClick={() => showFile(null)} /><h2 title={file.path}><bdi>{name}</bdi></h2></PanelHead>
      {!gone && (
        <div className="item-bar">
          <span className="item-type">{formatBytes(bytes)}</span>
          <span className="item-actions">
            {typeof content?.text === "string" && <CopyButton iconOnly small text={content.text} />}
            <AttachButton file={file} onAttached={() => { if (narrow) closePanel(); }} />
            <Button small look="quiet" needsServer onClick={onKeep}>{words.keep}</Button>
            <Button small look="quiet" needsServer blocked={noSaving} onClick={() => downloadFile(conversationId, id)}>{words.download}</Button>
          </span>
        </div>
      )}
      {!gone && !problem && isPicture && <div className="picture-place"><PictureView of={{ conversationId, fileId: id }} name={name} picture={picture} bytes={bytes} version={changedAt} height={picture?.mediaType === "image/svg+xml" ? 240 : 480} /></div>}
      {gone || problem ? <div className="panel-body"><Notice tone={gone ? "warn" : "error"}>{gone ? words.gone : problem}</Notice></div>
        : !content ? <div className="panel-body"><Loading /></div>
          : content.text === null ? !isPicture && <div className="panel-body"><p className="empty">{words.notShown}</p></div>
            : <pre className="item-source" tabIndex={0} role="region" aria-label={name}><code><Code text={content.text} language={languageOf(name)} /></code></pre>}
    </>
  );
}
