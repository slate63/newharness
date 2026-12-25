import type { Params } from "@newharness/protocol";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CommentBar } from "../comments/comment-bar.tsx";
import { pickFiles, useHostBlock } from "../host.ts";
import { LocalPicture, PictureView } from "../pictures/picture.tsx";
import { ResearchDialog } from "../research/research-dialog.tsx";
import { useResearchReady } from "../state/research.ts";
import { webStatus } from "../state/web.ts";
import { useWaitingComments } from "../state/comments.ts";
import { showToast } from "../state/toasts.ts";
import { addFiles, changeDraft, draftOf, drafts, isUnsent, removeFile, setPrivate, type DraftFile } from "../state/drafts.ts";
import { useFeature } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { Icon } from "../ui/icons.tsx";
import { AboutLine } from "./about-line.tsx";
import type { ChatCommand } from "./chat-command.ts";
import { attachPhoto, comingPhotos } from "./photo.ts";
import { type Fork, SendButton } from "./send-button.tsx";
import { ComposerMenuList, menuAttributes, useComposerMenu } from "./composer-menu.tsx";
import { formatBytes } from "../ui/format.ts";
import { MenuItem, Popover } from "../ui/popover.tsx";
import { useTouch } from "../ui/touch.ts";
import { DictateBar, DictateButton, useDictating } from "../voice/dictate-button.tsx";
import { dropMarks, finishAll, moveCaret } from "../voice/dictate.ts";

const words = strings.chat;

/** Why files cannot be attached, or null when they can. */
export function useAttachBlock(): string | null {
  const offered = useFeature("attachments");
  const host = useHostBlock("pick-file");
  return offered ? host : strings.attachments.unavailable;
}

/** The message box with its controls. `draftId` says whose draft it edits; `controls` are the pickers below the send button. */
export function Composer({ draftId, incognito, projectId = null, workspaceId = null, agent = false, newChat = null, blocked, onSend, onFork, onCommand, onStop, beside, controls }: {
  draftId: string; incognito: boolean; projectId?: string | null; workspaceId?: string | null; agent?: boolean; /** How a chat that does not exist yet begins. */ newChat?: Params<"conversations.create"> | null; blocked: string | null; /** With the condition of a `/goal` that begins a conversation. */ onSend: (goal?: string) => void; /** Sends to a copy of the conversation, where there is one. */ onFork?: Fork; /** Takes commands about the conversation, where there is one. */ onCommand?: (command: ChatCommand) => void; onStop?: (() => void) | undefined; /** Stands beside the paperclip. */ beside?: ReactNode; controls: ReactNode;
}) {
  const draft = useStore(drafts, (all) => draftOf(all, draftId));
  const box = useRef<HTMLTextAreaElement>(null);
  const menuId = useId();
  const [caret, setCaret] = useState(0);
  const noFiles = useAttachBlock();
  const menu = useComposerMenu({ draftId, incognito, projectId, workspaceId, agent, text: draft.text, caret, mayAttach: useFeature("attachments"), inConversation: onCommand !== undefined });
  const isDictating = useDictating(draftId);
  const isEmpty = draft.text.trim() === "" && draft.files.length === 0;
  const uploading = !isUnsent(draftId) && draft.files.some((entry) => !entry.uploaded);
  const waiting = useWaitingComments(draftId);
  const photoComing = useStore(comingPhotos, (all) => draftId in all);
  const researchReady = useResearchReady();
  const webProblem = useStore(webStatus, (status) => status?.problem || null);
  const [researching, setResearching] = useState(false);
  const research = researchReady && !agent && !incognito ? { blocked: blocked ?? webProblem ?? (photoComing ? strings.attachments.photoComing : null), open: () => setResearching(true) } : null;
  // A command is about the conversation itself, which is at work. A goal waits for the step under way, like a message.
  const reason = blocked ?? (onStop && menu.command && menu.command.name !== "goal" ? words.busy : null) ?? (photoComing ? strings.attachments.photoComing : uploading ? strings.attachments.uploading : isEmpty && !isDictating && waiting.length === 0 ? words.empty : null);

  /** On a phone this would throw the keyboard over the conversation. */
  const focusBox = (): void => { if (matchMedia("(pointer: fine)").matches) box.current?.focus({ preventScroll: true }); };

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }, [draft.text]);
  useEffect(() => focusBox(), [draftId]);
  const { about } = draft;
  const lastAbout = useRef({ draftId, about });
  // Somebody who marked a passage writes next what is to happen with it, also on a phone.
  useEffect(() => {
    const last = lastAbout.current;
    lastAbout.current = { draftId, about };
    if (about && last.draftId === draftId && last.about !== about) box.current?.focus({ preventScroll: true });
  }, [draftId, about]);

  return (
    <form className="composer" onSubmit={(event) => {
      event.preventDefault();
      if (reason) return;
      if (isDictating) {
        const form = event.currentTarget;
        // Whoever presses Send while speaking means what was said too, so it goes once that is written.
        return void finishAll().then((isWhole) => { if (isWhole) setTimeout(() => { if (form.isConnected) form.requestSubmit(); }); });
      }
      dropMarks(draftId);
      const left = draftOf(drafts.get(), draftId);
      if (left.text.trim() === "" && left.files.length === 0 && waiting.length === 0) return;
      // The draft stays, for the person to change.
      if (menu.refusal) return showToast("error", menu.refusal);
      if (!menu.command || !onCommand) return onSend(menu.goal ?? undefined);
      changeDraft(draftId, (current) => ({ ...current, text: "" }));
      onCommand(menu.command);
    }}>
      <CommentBar conversationId={draftId} waiting={waiting} blocked={reason} onGone={focusBox} />
      {about && <AboutLine about={about} onRemove={() => { changeDraft(draftId, (current) => ({ ...current, about: undefined })); focusBox(); }} />}
      {draft.files.length > 0 && (
        <ul className="chips" aria-label={strings.attachments.list}>
          {draft.files.map((entry) => (
            <FileChip key={entry.key} draftId={draftId} entry={entry} />
          ))}
        </ul>
      )}
      {photoComing && <p className="help" role="status">{strings.attachments.photoComing}</p>}
      {draft.fromLink && <p className="composer-from-link help" role="status">{strings.desktop.opened.fromLink}</p>}
      <DictateBar draftId={draftId} />
      <ComposerMenuList id={menuId} menu={menu} />
      <div className="composer-line">
        <textarea
          {...menuAttributes(menuId, menu)}
          ref={box} dir="auto" rows={1} value={draft.text} maxLength={400_000} aria-label={words.composer} placeholder={onStop && !blocked ? words.placeholderBusy : words.placeholder} aria-description={draft.fromLink ? strings.desktop.opened.fromLink : words.sendHint}
          onChange={(event) => { setCaret(event.target.selectionStart); moveCaret(draftId, event.target.selectionStart); changeDraft(draftId, (current) => ({ ...current, text: event.target.value, fromLink: current.fromLink && event.target.value !== "" })); }}
          onSelect={(event) => { setCaret(event.currentTarget.selectionStart); moveCaret(draftId, event.currentTarget.selectionStart); }}
          onKeyDown={(event) => {
            if (menu.onKey(event)) return;
            // A text from a link can come while somebody types, and the Enter was then meant for something else. It makes a new line.
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || draft.fromLink) return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }}
          onPaste={(event) => {
            const files = [...event.clipboardData.files];
            // Copied text may bring a picture of itself along; then the text is what was meant.
            if (files.length === 0 || noFiles || event.clipboardData.getData("text/plain")) return;
            event.preventDefault();
            addFiles(draftId, files);
          }}
        />
        <DictateButton draftId={draftId} box={box} />
        {onStop && <Button look={isEmpty ? "primary" : "plain"} icon="stop" needsServer onClick={onStop} {...(isEmpty ? { children: words.stop } : { "aria-label": words.stop, hint: words.stop })} />}
        {(!onStop || !isEmpty) && <SendButton blocked={reason} busy={onStop !== undefined} forkBlocked={isEmpty ? words.empty : null} onFork={menu.command ? undefined : onFork} />}
      </div>
      <div className="composer-row">
        <Clip draftId={draftId} blocked={noFiles ?? (photoComing ? strings.attachments.photoComing : null)} research={research} />
        {beside}
        <div className="composer-controls">{controls}</div>
      </div>
      {/* Outside this form, which Return in the dialog would send. */}
      {research && researching && createPortal(<ResearchDialog draftId={draftId} projectId={projectId} newChat={newChat} onClose={() => setResearching(false)} />, document.body)}
    </form>
  );
}

type ResearchOffer = { blocked: string | null; open: () => void };
/** The paperclip and research. Where a finger is used first both are in one menu, which offers the camera too. */
function Clip({ draftId, blocked, research }: { draftId: string; blocked: string | null; research: ResearchOffer | null }) {
  const { add, takePhoto, chooseFile } = strings.attachments;
  const choose = (): void => void pickFiles().then((files) => addFiles(draftId, files));
  const researchTitle = strings.research.title;
  if (!useTouch()) {
    return (
      <>
        <IconButton icon="clip" label={add} blocked={blocked} needsServer onClick={choose} />
        {research && <IconButton icon="research" label={researchTitle} aria-haspopup="dialog" blocked={research.blocked} needsServer onClick={research.open} />}
      </>
    );
  }
  const label = research ? strings.research.attachOr : add;
  return (
    <Popover menu label={label} button={{ look: "quiet", icon: "clip", "aria-label": label, hint: label, blocked, needsServer: true }}>
      {(close) => (
        <>
          <MenuItem icon="camera" onSelect={() => { close(); void attachPhoto(draftId); }}>{takePhoto}</MenuItem>
          <MenuItem icon="clip" onSelect={() => { close(); choose(); }}>{chooseFile}</MenuItem>
          {research && <MenuItem icon="research" blocked={research.blocked} onSelect={() => { close(); research.open(); }}>{researchTitle}</MenuItem>}
        </>
      )}
    </Popover>
  );
}

/** One attached file before it is sent: how it is getting there, how the model will receive it, and whether it is private. */
function FileChip({ draftId, entry }: { draftId: string; entry: DraftFile }) {
  const { name, source, uploaded, progress } = entry;
  const canRemember = useFeature("memory");
  const percent = Math.round(progress * 100);
  const isWaiting = uploaded === null && isUnsent(draftId);
  // The server's note says more than the plain label, except for text, where there is nothing to explain.
  const status = uploaded ? (uploaded.delivery !== "text" && uploaded.note) || strings.attachments.delivery[uploaded.delivery] : isWaiting ? (source.type === "file" ? formatBytes(source.file.size) : strings.attachments.later) : source.type === "file" ? strings.attachments.progress(percent) : strings.attachments.fetching;
  return (
    <li className={uploaded?.delivery === "unreadable" || entry.keepsPlace ? "file-chip file-chip-warn" : "file-chip"}>
      {source.type === "file" ? <LocalPicture file={source.file} name={name} picture={uploaded?.picture ?? null} />
        : uploaded?.picture && <PictureView of={{ conversationId: draftId, attachmentId: uploaded.id }} name={name} picture={uploaded.picture} bytes={uploaded.bytes} height={40} />}
      <div className="file-chip-head">
        <Icon name={source.type === "resource" ? "connector" : "clip"} size={14} />
        <span className="chip-name" title={name}>{name}</span>
        <IconButton small icon="close" label={strings.attachments.remove(name)} onClick={() => removeFile(draftId, entry.key)} />
      </div>
      <small>{status}</small>
      {entry.keepsPlace && <small className="file-chip-place">{strings.attachments.keepsPlace}</small>}
      {!uploaded && !isWaiting && source.type === "file" && <progress value={progress} aria-label={strings.attachments.progress(percent)} />}
      {canRemember && source.type === "file" && (
        <label className="file-chip-private" title={strings.attachments.privateHelp}>
          <input type="checkbox" checked={entry.private} aria-label={strings.attachments.privateLabel(name)} aria-description={strings.attachments.privateHelp} onChange={(event) => setPrivate(draftId, entry, event.target.checked)} />
          {strings.attachments.makePrivate}{entry.private && <small>{strings.attachments.privateHelp}</small>}
        </label>
      )}
    </li>
  );
}
