import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { openLayer } from "../state/layers.ts";
import { strings } from "../strings.ts";
import { Button, IconButton } from "./button.tsx";
import { useNarrow } from "./narrow.ts";

/**
 * A modal dialog on the browser's own element: the page behind is inert, Escape closes it, and focus goes back where it was.
 * On a phone Back closes it too. That is easily done by mistake, so it asks first when something was written. `unsaved` says so where the dialog knows better.
 */
export function Dialog({ title, onClose, children, wide = false, unsaved }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; unsaved?: boolean }) {
  const element = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const isNarrow = useNarrow();
  const [asking, setAsking] = useState(false);
  const entered = useRef(new Set<EventTarget>());
  const goBack = (): void => (isNarrow && (unsaved ?? [...entered.current].some(holdsText)) ? setAsking(true) : onClose());
  const latest = useRef(goBack);
  useEffect(() => { latest.current = goBack; });
  useEffect(() => {
    const dialog = element.current;
    const before = document.activeElement;
    if (dialog && !dialog.open) dialog.showModal();
    // Opening puts the focus on the first control, which is Close, and a field cannot take it before the dialog is open.
    dialog?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => {
      dialog?.close();
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);
  useEffect(() => openLayer(() => latest.current()), []);
  return (
    <dialog
      ref={element}
      className={wide ? "dialog dialog-wide" : "dialog"}
      aria-labelledby={titleId}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        goBack();
      }}
      // A browser lets a page hold a dialog open only once, and closes it by itself the next time.
      onClose={(event) => {
        if (event.target !== event.currentTarget || event.currentTarget.open) return;
        event.currentTarget.showModal();
        goBack();
      }}
      onInput={({ target }) => entered.current.add(target)}
    >
      <div className="dialog-head">
        <h2 id={titleId}>{title}</h2>
        <IconButton icon="close" label={strings.close} onClick={onClose} />
      </div>
      {children}
      {asking && <ConfirmDialog danger needsServer={false} title={strings.unsaved.title} text={strings.unsaved.text} action={strings.unsaved.action} onClose={() => setAsking(false)} onConfirm={() => { setAsking(false); onClose(); }} />}
    </dialog>
  );
}
/** Whether something is written there. A search is not worth a question, nor a choice, which is made again with one tap. */
const holdsText = (target: EventTarget): boolean =>
  (target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && !["search", "checkbox", "radio", "file"].includes(target.type))) && target.value !== "";

export function ConfirmDialog({ title, text, action, cancel = strings.cancel, danger = false, busy = false, needsServer = true, onConfirm, onClose, children }: {
  title: string; text: ReactNode; action: string; cancel?: string; danger?: boolean; busy?: boolean; needsServer?: boolean; onConfirm: () => void; onClose: () => void; children?: ReactNode;
}) {
  return (
    <Dialog title={title} onClose={onClose}>
      <p>{text}</p>
      {children}
      <div className="dialog-actions">
        <Button onClick={onClose}>{cancel}</Button>
        <Button look={danger ? "danger" : "primary"} needsServer={needsServer} blocked={busy ? strings.loading : null} onClick={onConfirm}>{action}</Button>
      </div>
    </Dialog>
  );
}
