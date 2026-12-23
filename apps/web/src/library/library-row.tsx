import type { LibraryEntry } from "@newharness/protocol";
import { Fragment, type MouseEvent } from "react";
import { saveTicket, useHostBlock } from "../host.ts";
import { DownloadMenu } from "../panel/download-menu.tsx";
import { ItemMenu } from "../panel/item-menu.tsx";
import { attempt, call } from "../state/calls.ts";
import { downloadFile } from "../state/files.ts";
import { openEntry, timeOf } from "../state/library.ts";
import { useProject } from "../state/projects.ts";
import { go, routeAddress } from "../state/route.ts";
import { strings } from "../strings.ts";
import { IconButton } from "../ui/button.tsx";
import { formatBytes, formatWhen } from "../ui/format.ts";
import { Icon } from "../ui/icons.tsx";
import { MenuItem, Popover } from "../ui/popover.tsx";

const words = strings.items.library;
type FileEntry = Extract<LibraryEntry, { kind: "file" }>;

export function LibraryRow({ entry, isOpen }: { entry: LibraryEntry; isOpen: boolean }) {
  const project = useProject(entry.projectId);
  const isItem = entry.kind === "item";
  const chat = isItem && entry.kept ? words.kept : isItem || entry.conversationId !== null ? entry.chat || strings.menu.untitled : null;
  const facts = [isItem ? strings.panel.types[entry.item.type] : `${words.file}, ${formatBytes(entry.bytes)}`, project?.name, chat, formatWhen(timeOf(entry))].filter((fact) => fact !== undefined && fact !== null);
  return (
    <li className={isOpen ? "library-row library-row-open" : "library-row"}>
      <Icon name={isItem ? "skill" : "clip"} />
      <div className="library-text">
        {isItem ? <ItemLink id={entry.item.id} title={entry.item.title || strings.panel.untitled} isOpen={isOpen} /> : <strong className="library-name"><bdi>{entry.name}</bdi></strong>}
        {isItem && entry.start.trim() && <p className="library-start">{entry.start}</p>}
        <p className="library-facts">{facts.map((fact, index) => <Fragment key={index}>{index > 0 && ", "}<bdi>{fact}</bdi></Fragment>)}</p>
      </div>
      <div className="library-actions">
        {isItem ? <><DownloadMenu item={entry.item} params={{ conversationId: entry.item.conversationId, id: entry.item.id }} /><ItemMenu item={entry.item} inList /></> : <FileActions file={entry} />}
      </div>
    </li>
  );
}

function ItemLink({ id, title, isOpen }: { id: string; title: string; isOpen: boolean }) {
  const open = (event: MouseEvent): void => {
    // With one of these keys the browser opens a tab or a window.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openEntry(id);
  };
  return <a className="library-name" href={routeAddress({ screen: "library", id })} aria-current={isOpen || undefined} onClick={open}><bdi>{title}</bdi></a>;
}

function download({ id, source, conversationId, projectId }: FileEntry): void {
  if (source === "made" && conversationId !== null) return downloadFile(conversationId, id);
  void attempt(async () => {
    if (conversationId !== null) saveTicket((await call("library.attachment", { conversationId, id })).ticket);
    else if (projectId !== null) saveTicket((await call("projects.downloadFile", { id: projectId, fileId: id })).ticket);
  });
}
function FileActions({ file }: { file: FileEntry }) {
  const { name, conversationId } = file;
  const noSaving = useHostBlock("save-file");
  const more = strings.items.menu.more(name);
  return (
    <>
      <IconButton small icon="down" label={strings.files.of(strings.files.download, name)} needsServer blocked={noSaving} onClick={() => download(file)} />
      {conversationId !== null && (
        <Popover menu label={more} button={{ look: "quiet", icon: "more", small: true, "aria-label": more, hint: more }}>
          {(close) => <MenuItem icon="out" onSelect={() => { close(); go({ screen: "conversation", id: conversationId }); }}>{words.openChat}</MenuItem>}
        </Popover>
      )}
    </>
  );
}
