import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button, type ButtonProps } from "./button.tsx";
import { isRightToLeft } from "./direction.ts";
import { Icon, type IconName } from "./icons.tsx";

const gap = 6;

/**
 * A button and the box it opens, on the browser's own popover: it closes on Escape or a click elsewhere, and focus returns to the button.
 * With `menu`, the arrow keys move between the items.
 */
export function Popover({ button, label, menu = false, children }: { button: ButtonProps; label: string; menu?: boolean; children: (close: () => void) => ReactNode }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback((): void => document.getElementById(id)?.hidePopover(), [id]);

  // A phone that is turned, or a window that changes size, must not leave the box half off the screen.
  useEffect(() => {
    if (!open) return undefined;
    const again = (): void => place(trigger.current, box.current);
    window.addEventListener("resize", again);
    // Nor must one whose content arrives after it was opened.
    const grown = new ResizeObserver(again);
    if (box.current) grown.observe(box.current);
    return () => { window.removeEventListener("resize", again); grown.disconnect(); };
  }, [open]);

  const opening = (): void => {
    setOpen(true);
    // The box has no size until the browser has opened it, which is just before the next frame is drawn.
    requestAnimationFrame(() => { place(trigger.current, box.current); begin(box.current, menu); });
  };

  return (
    <>
      <Button {...button} ref={trigger} popoverTarget={button.blocked ? undefined : id} aria-haspopup={menu ? "menu" : "dialog"} aria-expanded={open} />
      <div
        ref={box}
        id={id}
        popover="auto"
        className={menu ? "popover popover-menu" : "popover"}
        role={menu ? "menu" : "dialog"}
        aria-label={label}
        tabIndex={-1}
        onBeforeToggle={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.newState === "open") opening();
          // The browser gives focus back only from the outermost box.
          else if (event.currentTarget.contains(document.activeElement)) trigger.current?.focus({ preventScroll: true });
        }}
        // Its content stays until it is closed, because focus can only be given back while the focused control is there.
        onToggle={(event) => event.target === event.currentTarget && event.newState === "closed" && setOpen(false)}
        onKeyDown={menu ? moveInMenu : undefined}
      >
        {open && children(close)}
      </div>
    </>
  );
}

export function place(trigger: HTMLElement | null, element: HTMLElement | null): void {
  if (!trigger || !element) return;
  const anchor = trigger.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = element;
  const below = anchor.bottom + gap + height <= innerHeight || anchor.top < innerHeight - anchor.bottom;
  // It begins where its button begins, by the direction of writing, and at the other edge when it does not fit there.
  const atLeft = anchor.left + width <= innerWidth - gap;
  const atRight = anchor.right - width >= gap;
  const left = (isRightToLeft() ? !atRight : atLeft) ? anchor.left : anchor.right - width;
  element.style.left = `${Math.max(gap, Math.min(left, innerWidth - width - gap))}px`;
  // Above its button a box is held by its lower edge, so that it stays there when its content changes.
  // Below it, a box that does not fit moves up over the button rather than off the screen.
  element.style.top = below ? `${Math.max(gap, Math.min(anchor.bottom + gap, innerHeight - gap - height))}px` : "auto";
  element.style.bottom = below ? "auto" : `${Math.max(gap, Math.min(innerHeight - anchor.top + gap, innerHeight - gap - height))}px`;
}

/** Gives the opened box the focus. Somebody quick may already be on a control in it. */
function begin(element: HTMLElement | null, menu: boolean): void {
  if (!element || element.contains(document.activeElement)) return;
  const first = menu ? (element.querySelector<HTMLElement>('[aria-checked="true"]') ?? items(element)[0]) : element;
  first?.focus({ preventScroll: true });
  if (menu) first?.scrollIntoView({ block: "nearest" });
}

const items = (box: HTMLElement): HTMLElement[] => [...box.querySelectorAll<HTMLElement>('[role^="menuitem"]')];

export function moveInMenu(event: KeyboardEvent<HTMLDivElement>): void {
  const list = items(event.currentTarget);
  const at = list.indexOf(document.activeElement as HTMLElement);
  const target = event.key === "ArrowDown" ? (at + 1) % list.length : event.key === "ArrowUp" ? (at - 1 + list.length) % list.length
    : event.key === "Home" ? 0 : event.key === "End" ? list.length - 1 : null;
  if (event.key === "Tab") event.currentTarget.hidePopover();
  if (target === null) return;
  event.preventDefault();
  list[target]?.focus();
}

export function MenuItem({ icon, danger = false, checked, blocked, onSelect, children }: {
  icon?: IconName; danger?: boolean; checked?: boolean; blocked?: string | null; onSelect: () => void; children: ReactNode;
}) {
  return (
    <button
      type="button"
      role={checked === undefined ? "menuitem" : "menuitemradio"}
      aria-checked={checked}
      aria-disabled={blocked ? true : undefined}
      title={blocked ?? undefined}
      tabIndex={-1}
      className={danger ? "menu-item menu-item-danger" : "menu-item"}
      onClick={() => !blocked && onSelect()}
    >
      {icon && <Icon name={icon} size={16} />}
      {checked !== undefined && <span className="menu-check">{checked && <Icon name="check" size={16} />}</span>}
      <span className="menu-text">{children}</span>
    </button>
  );
}
