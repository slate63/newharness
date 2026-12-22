import { useEffect, useState, type ReactNode } from "react";
import { strings } from "../strings.ts";
import { showToast } from "../state/toasts.ts";
import { Button, IconButton, type ButtonProps } from "./button.tsx";
import { Icon, type IconName } from "./icons.tsx";

export function Badge({ tone = "plain", children, hint }: { tone?: "plain" | "accent" | "ok" | "warn" | "danger"; children: ReactNode; hint?: string }) {
  return <span className={`badge badge-${tone}`} title={hint}>{children}</span>;
}

export function Notice({ tone = "info", icon, children, action }: { tone?: "info" | "warn" | "error"; icon?: IconName; children: ReactNode; action?: ReactNode }) {
  return (
    <div className={`notice notice-${tone}`}>
      {(icon ?? (tone !== "info" && "warning")) && <Icon name={icon ?? "warning"} />}
      <div className="notice-text">{children}</div>
      {action}
    </div>
  );
}

export function Loading({ label = strings.loading }: { label?: string }) {
  return <p className="loading" role="status"><span className="spinner" aria-hidden="true" />{label}</p>;
}

/** Without https a browser has no clipboard for pages, only the older copy command, which copies what is selected. */
async function writeText(text: string): Promise<void> {
  if (window.isSecureContext) return navigator.clipboard.writeText(text);
  const before = document.activeElement;
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true;
  field.setAttribute("aria-hidden", "true");
  field.style.cssText = "position:fixed;top:0;opacity:0";
  // Only what is inside an open dialog can be selected.
  (before?.closest("dialog") ?? document.body).append(field);
  field.select();
  const copied = document.execCommand("copy");
  field.remove();
  if (before instanceof HTMLElement) before.focus({ preventScroll: true });
  if (!copied) throw new Error("not copied");
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await writeText(text);
    return true;
  } catch {
    showToast("error", strings.errors.copy);
    return false;
  }
}

/** True for a moment after a copy. */
function useCopied(): [boolean, (copied: boolean) => void] {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return [copied, setCopied];
}

/** Copies something the server still has to send, and shows on the button that it worked. */
export function CopyLaterButton({ label, load }: { label: string; load: () => Promise<string> }) {
  const [copied, setCopied] = useCopied();
  return <IconButton small icon={copied ? "check" : "copy"} label={copied ? strings.copied : label} needsServer onClick={() => void copyLater(load()).then(setCopied)} />;
}

/** Copies text that still has to arrive. The browser is told at once, because it allows copying only straight after a click. */
async function copyLater(text: Promise<string>): Promise<boolean> {
  try {
    if (!window.isSecureContext) await writeText(await text);
    else await navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then((value) => new Blob([value], { type: "text/plain" })) })]);
    return true;
  } catch {
    showToast("error", strings.errors.copy);
    return false;
  }
}

export function CopyButton({ text, label = strings.copy, iconOnly = false, ...rest }: { text: string; label?: string; iconOnly?: boolean } & Omit<ButtonProps, "children" | "icon">) {
  const [copied, setCopied] = useCopied();
  const copy = (): void => void copyText(text).then(setCopied);
  if (iconOnly) return <IconButton {...rest} icon={copied ? "check" : "copy"} label={copied ? strings.copied : label} onClick={copy} />;
  return <Button look="quiet" small {...rest} icon={copied ? "check" : "copy"} onClick={copy}>{copied ? strings.copied : label}</Button>;
}

/** A button that shows it is working and cannot be pressed twice. */
export function ActionButton({ action, busyLabel, children, blocked, ...rest }: Omit<ButtonProps, "onClick"> & { action: () => Promise<unknown>; busyLabel?: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button needsServer {...rest} blocked={busy ? (busyLabel ?? strings.loading) : blocked} aria-busy={busy || undefined}
      onClick={() => {
        setBusy(true);
        void action().finally(() => setBusy(false));
      }}
    >{busy && busyLabel ? busyLabel : children}</Button>
  );
}
