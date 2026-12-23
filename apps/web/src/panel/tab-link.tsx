import { type ReactNode, useEffect, useState } from "react";
import { useHostBlock } from "../host.ts";
import { call, explain } from "../state/calls.ts";
import { saveNow } from "../state/item-edits.ts";
import { useServerBlock } from "../ui/button.tsx";
import { Icon, type IconName } from "../ui/icons.tsx";
import { useDark } from "../ui/theme.ts";
import type { ItemParams } from "./download-menu.tsx";

/**
 * An entry of a menu that shows an item in a tab of its own. A real link, so that every browser lets it open one.
 * Its address works for a short while only, so each opening of the menu asks for a new one.
 */
export function TabLink({ params, mode, icon, hint, onOpen, children }: { params: ItemParams; mode: "present" | "print"; icon?: IconName; hint: string; onOpen: () => void; children: ReactNode }) {
  const { conversationId, id, version } = params;
  const theme = useDark() ? "dark" : "light";
  const noTab = useHostBlock("open-browser");
  const away = useServerBlock();
  const [url, setUrl] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let isWanted = true;
    // What was just typed belongs to it.
    saveNow(id).then(() => call("panel.frame", { conversationId, id, theme, mode, ...(version !== undefined && { version }) })).then((found) => { if (isWanted) { setUrl(found.url); setProblem(null); } }, (error: unknown) => { if (isWanted) setProblem(explain(error)); });
    return () => { isWanted = false; };
  }, [conversationId, id, version, theme, mode]);
  const block = noTab ?? away ?? problem;
  const address = block === null && url !== null ? url : undefined;
  return (
    <a
      // Without an address a click opens nothing, so the menu stays.
      className="menu-item" role="menuitem" tabIndex={-1} aria-disabled={address === undefined || undefined} href={address} target="_blank" rel="noopener noreferrer" onClick={() => { if (address !== undefined) onOpen(); }}
      onKeyDown={(event) => { if (event.key === " ") { event.preventDefault(); event.currentTarget.click(); } }}
    >
      {icon && <Icon name={icon} size={16} />}<span className="menu-text">{children}<small>{block ?? hint}</small></span>
    </a>
  );
}
