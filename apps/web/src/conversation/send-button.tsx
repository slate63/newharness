import { useEffect, useId, useRef, useState } from "react";
import { strings } from "../strings.ts";
import { Button, useServerBlock } from "../ui/button.tsx";
import { MenuItem, moveInMenu, place } from "../ui/popover.tsx";

const words = strings.chat;
/** Passing over the button does not open the menu, and slipping off it does not close it at once. */
const wait = { open: 150, close: 250, press: 500 };
/** How far a finger that holds still may slip, in pixels. */
const slip = 10;

/**
 * Sends on a click. Resting the mouse on it offers the other way to send; so do an arrow key while it has the focus, and a long press
 * on a touch screen, which is timed here because Safari on a phone does not report one. The writing goes on meanwhile: a menu that a mouse opened does not take the focus.
 */
/** Sends to a copy of the conversation. */
export type Fork = { send: () => void; /** The same with a copy of its files, where it has files that can be copied. */ withFiles?: (() => void) | undefined };
type Props = { blocked: string | null; /** The model works, so the message waits for its step to end. */ busy: boolean; /** Why nothing can go to a copy alone. Comments that wait do not go there. */ forkBlocked: string | null };
export const SendButton = ({ blocked, busy, forkBlocked, onFork }: Props & { onFork?: Fork | undefined }) =>
  onFork ? <SendWithMenu blocked={blocked} busy={busy} forkBlocked={forkBlocked} onFork={onFork} /> : <Button type="submit" look="primary" icon="up" needsServer blocked={blocked} hint={words.sendHint} aria-label={words.send} />;

function SendWithMenu({ blocked, busy, forkBlocked, onFork }: Props & { onFork: Fork }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [open, setOpen] = useState(false);
  const press = useRef({ x: 0, y: 0, touch: false, held: false });
  const away = useServerBlock();
  const reason = away ?? blocked;
  useEffect(() => () => clearTimeout(timer.current), []);

  const show = (withFocus: boolean): void => {
    clearTimeout(timer.current);
    if (!box.current || !button.current) return;
    if (!box.current.matches(":popover-open")) box.current.showPopover();
    place(button.current, box.current);
    if (withFocus) box.current.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true });
  };
  const hide = (): void => { clearTimeout(timer.current); if (box.current?.matches(":popover-open")) box.current.hidePopover(); };
  const later = (work: () => void, ms: number): void => { clearTimeout(timer.current); timer.current = setTimeout(work, ms); };
  return (
    <span
      className="send"
      onPointerEnter={(event) => { if (event.pointerType === "mouse") later(() => show(false), wait.open); }}
      onPointerLeave={(event) => { if (event.pointerType === "mouse") later(hide, wait.close); }}
      // Phones that do report a long press may do so before it is timed here.
      onContextMenu={(event) => { event.preventDefault(); press.current.held = press.current.touch; show(false); }}
    >
      <Button
        ref={button} type="submit" look="primary" icon="up" needsServer blocked={blocked} aria-label={words.send} aria-haspopup="menu" aria-expanded={open} aria-controls={id}
        onPointerDown={({ pointerType, clientX: x, clientY: y }) => {
          press.current = { x, y, touch: pointerType === "touch", held: false };
          if (pointerType === "touch") later(() => { press.current.held = true; show(false); }, wait.press);
        }}
        onPointerMove={({ pointerType, clientX, clientY }) => { if (pointerType === "touch" && !press.current.held && Math.hypot(clientX - press.current.x, clientY - press.current.y) > slip) clearTimeout(timer.current); }}
        onPointerCancel={() => clearTimeout(timer.current)}
        // Lifting the finger counts as a touch outside the menu and closes it, so it is opened again after that, and after the click if one follows.
        onPointerUp={({ pointerType }) => { if (pointerType !== "touch") return; clearTimeout(timer.current); if (press.current.held) later(() => show(false), 0); }}
        // The click that ends a long press does not send. One from the keyboard counts no clicks.
        onClickCapture={(event) => { if (!press.current.held || event.detail === 0) return; event.preventDefault(); later(() => show(false), 0); }}
        onKeyDown={(event) => { if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return; event.preventDefault(); show(true); }}
      />
      <div
        ref={box} id={id} popover="auto" role="menu" aria-label={words.sendOptions} tabIndex={-1} className="popover popover-menu"
        onToggle={(event) => setOpen(event.newState === "open")}
        onKeyDown={moveInMenu}
      >
        <MenuItem icon="up" blocked={reason} onSelect={() => { hide(); button.current?.form?.requestSubmit(); }}>{words.send}{busy && <small>{words.sendWhileBusy}</small>}</MenuItem>
        <MenuItem icon="branch" blocked={reason ?? forkBlocked} onSelect={() => { hide(); onFork.send(); }}>{words.sendToFork}<small>{words.sendToForkHelp}</small></MenuItem>
        {onFork.withFiles && <MenuItem icon="box" blocked={reason ?? forkBlocked} onSelect={() => { hide(); onFork.withFiles?.(); }}>{strings.copies.sendToFork}<small>{strings.copies.sendToForkHelp}</small></MenuItem>}
      </div>
    </span>
  );
}
