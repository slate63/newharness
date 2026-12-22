import { useEffect, useId, useRef, type ReactNode } from "react";
import { strings } from "../strings.ts";
import { Button, IconButton } from "./button.tsx";

/** A modal dialog on the browser's own element: the page behind is inert, Escape closes it, and focus goes back where it was. */
export function Dialog({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const element = useRef<HTMLDialogElement>(null);
  const titleId = useId();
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
  return (
    <dialog
      ref={element}
      className={wide ? "dialog dialog-wide" : "dialog"}
      aria-labelledby={titleId}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-head">
        <h2 id={titleId}>{title}</h2>
        <IconButton icon="close" label={strings.close} onClick={onClose} />
      </div>
      {children}
    </dialog>
  );
}

export function ConfirmDialog({ title, text, action, danger = false, busy = false, onConfirm, onClose }: {
  title: string; text: ReactNode; action: string; danger?: boolean; busy?: boolean; onConfirm: () => void; onClose: () => void;
}) {
  return (
    <Dialog title={title} onClose={onClose}>
      <p>{text}</p>
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <Button look={danger ? "danger" : "primary"} needsServer blocked={busy ? strings.loading : null} onClick={onConfirm}>{action}</Button>
      </div>
    </Dialog>
  );
}
