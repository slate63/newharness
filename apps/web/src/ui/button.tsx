import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import { link } from "../state/session.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Icon, type IconName } from "./icons.tsx";

export type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "disabled" | "title"> & {
  look?: "primary" | "plain" | "quiet" | "danger";
  icon?: IconName;
  /** Why the button cannot be used now. It stays reachable by keyboard so the reason can be read. */
  blocked?: string | null | undefined;
  /** Off for the few buttons that work without the server. */
  needsServer?: boolean;
  hint?: string;
  small?: boolean;
  ref?: Ref<HTMLButtonElement>;
  children?: ReactNode;
};

/** The reason nothing can be sent to the server right now, or null. */
export const useServerBlock = (): string | null => useStore(link, ({ status }) => (status === "open" ? null : strings.connection.blocked));

export function Button({ look = "plain", icon, blocked, needsServer = false, hint, small = false, onClick, className, children, type = "button", ...rest }: ButtonProps) {
  const away = useServerBlock();
  const reason = (needsServer ? away : null) ?? blocked ?? null;
  const classes = ["button", `button-${look}`, small ? "button-small" : "", icon && children === undefined ? "button-icon" : "", className ?? ""].filter(Boolean).join(" ");
  return (
    <button
      {...rest}
      type={type}
      className={classes}
      title={reason ?? hint}
      aria-disabled={reason === null ? undefined : true}
      aria-description={reason ?? undefined}
      onClick={(event) => {
        if (reason === null) return onClick?.(event);
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {icon && <Icon name={icon} size={small ? 16 : 18} />}
      {children}
    </button>
  );
}

/** An icon alone always needs a name. */
export function IconButton({ label, hint, ...props }: Omit<ButtonProps, "children" | "icon"> & { icon: IconName; label: string }) {
  return <Button look="quiet" {...props} aria-label={label} hint={hint ?? label} />;
}
