import type { MadeFile } from "@newharness/protocol";
import { useState } from "react";
import { useAttachBlock } from "../conversation/composer.tsx";
import { useHostBlock } from "../host.ts";
import { PictureView } from "../pictures/picture.tsx";
import { attachMade } from "../state/drafts.ts";
import { downloadFile, files, showFile } from "../state/files.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { formatBytes } from "../ui/format.ts";
import { Icon } from "../ui/icons.tsx";
import "../styles/files.css";

const words = strings.files;
/** More than this fold away. */
const mostCards = 6;
const none: MadeFile[] = [];

/** The files that a step made or a tool handed over, by their ids. One that is not listed is left out. */
export function FileCards({ conversationId, ids }: { conversationId: string; ids: readonly string[] }) {
  const list = useStore(files, (state) => (state.conversationId === conversationId ? (state.list ?? none) : none));
  const [all, setAll] = useState(false);
  const byId = new Map(list.map((file) => [file.id, file]));
  const found = ids.flatMap((id) => byId.get(id) ?? []);
  if (found.length === 0) return null;
  const shown = all ? found : found.slice(0, mostCards);
  return (
    <div className="made-cards">
      <ul aria-label={words.title}>{shown.map((file) => <Card key={file.id} file={file} />)}</ul>
      {found.length > shown.length && <Button look="quiet" small icon="chevronDown" onClick={() => setAll(true)}>{words.moreFiles(found.length - shown.length)}</Button>}
    </div>
  );
}

function Card({ file }: { file: MadeFile }) {
  const { id, conversationId, name, bytes, gone, picture, changedAt } = file;
  const noSaving = useHostBlock("save-file");
  return (
    <li className="made-card">
      {!gone && picture && <div className="made-card-picture"><PictureView of={{ conversationId, fileId: id }} name={name} picture={picture} bytes={bytes} version={changedAt} height={112} /></div>}
      <p className="made-card-head"><Icon name="skill" size={16} /><strong title={file.path}><bdi>{name}</bdi></strong>{!gone && <small>{formatBytes(bytes)}</small>}</p>
      {gone ? <p className="help">{words.gone}</p> : (
        <div className="made-card-actions">
          <Button look="quiet" small aria-label={words.of(words.open, name)} onClick={() => showFile(id)}>{words.open}</Button>
          <Button look="quiet" small needsServer blocked={noSaving} aria-label={words.of(words.download, name)} onClick={() => downloadFile(conversationId, id)}>{words.download}</Button>
          <AttachButton file={file} />
        </div>
      )}
    </li>
  );
}

export function AttachButton({ file, onAttached }: { file: MadeFile; onAttached?: () => void }) {
  const blocked = useAttachBlock();
  return <IconButton small icon="clip" label={words.of(words.attach, file.name)} hint={words.attach} needsServer blocked={blocked} onClick={() => { attachMade(file.conversationId, file); onAttached?.(); }} />;
}
