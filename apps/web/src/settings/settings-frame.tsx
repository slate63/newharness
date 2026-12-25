import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ScreenHead } from "../conversation/conversation-screen.tsx";
import { attempt } from "../state/calls.ts";
import { computers } from "../state/devices.ts";
import { unsavedTitles } from "../state/item-edits.ts";
import { unsavedPaths } from "../state/workfiles.ts";
import { goInstead, type Route, routeAddress } from "../state/route.ts";
import { serverInfo, useIsAdministrator } from "../state/server-info.ts";
import { signOut } from "../state/session.ts";
import { useStore } from "../state/store.ts";
import { setMenuOpen } from "../state/view.ts";
import { useWaiting } from "../state/waiting.ts";
import { strings } from "../strings.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { Icon } from "../ui/icons.tsx";
import { useNarrow } from "../ui/narrow.ts";
import { Badge } from "../ui/parts.tsx";
import { type EntryKey, type MenuGroup, menuGroups } from "./menu.ts";

const words = strings.settings;
const noFeatures: string[] = [];
const firstSection: Route = { screen: "settings", section: "general" };
const linkId = (key: EntryKey): string => `settings-${key}`;

/** The settings menu beside a screen. A narrow screen has room for one of the two: `entry` is null while it shows the menu. */
export function SettingsFrame({ entry, address, children }: { entry: EntryKey | null; address: string; children: ReactNode }) {
  const isNarrow = useNarrow();
  const pane = useRef<HTMLDivElement>(null);
  const shown = entry ?? "general";
  const isFirst = entry === null && !isNarrow;
  const place = isFirst ? routeAddress(firstSection) : address;
  const before = useRef({ entry, place });
  // The menu's own address would show the list, and drop what was typed, as soon as the window became narrow.
  useEffect(() => {
    if (isFirst) goInstead(firstSection);
  }, [isFirst]);
  useEffect(() => {
    const from = before.current;
    before.current = { entry, place };
    if (!isNarrow) document.getElementById(linkId(shown))?.scrollIntoView({ block: "nearest" });
    if (from.place === place) return;
    // Back in the list, the focus goes to the entry that was open.
    if (isNarrow && entry === null) return void (from.entry && document.getElementById(linkId(from.entry))?.focus());
    // A link that is still there, as in the menu beside the screen, keeps it. Otherwise it goes to the title of what opened.
    if (document.activeElement !== document.body) return;
    const title = pane.current?.querySelector("h1");
    title?.setAttribute("tabindex", "-1");
    title?.focus();
  }, [entry, place, shown, isNarrow]);

  const back = <a className="button button-quiet button-small" href={routeAddress({ screen: "new" })}>{words.backToChat}</a>;
  if (isNarrow && entry === null) {
    return <><ScreenHead title={words.title}>{back}</ScreenHead><div className="settings-list"><SettingsMenu current={null} /></div></>;
  }
  return (
    <div className="settings">
      {isNarrow ? (
        <div className="settings-bar">
          <IconButton icon="menu" label={strings.menu.open} onClick={() => setMenuOpen(true)} />
          <a className="button button-quiet button-small" href={routeAddress({ screen: "settings", section: null })} aria-label={words.backToMenu}><Icon name="chevronLeft" size={16} />{words.title}</a>
          {back}
        </div>
      ) : (
        <div className="settings-side"><div className="settings-side-head"><p>{words.title}</p>{back}</div><SettingsMenu current={shown} /></div>
      )}
      <div ref={pane} className="settings-pane">{children}</div>
    </div>
  );
}

function SettingsMenu({ current }: { current: EntryKey | null }) {
  const features = useStore(serverInfo, ({ info }) => info?.features ?? noFeatures);
  const administrator = useIsAdministrator();
  const mayAdd = useStore(serverInfo, ({ info }) => info?.mayAddComputers ?? false);
  const hasComputers = useStore(computers, (list) => (list?.length ?? 0) > 0);
  const [unsaved, setUnsaved] = useState<string[]>([]);
  /** What was written in a file, or in an item and cannot be saved, goes with the session, so it asks first. */
  const leave = async (): Promise<void> => {
    const titles = [...(await unsavedTitles()), ...unsavedPaths()];
    if (titles.length > 0) setUnsaved(titles);
    else await signOut();
  };
  return (
    <nav className="settings-nav" aria-label={words.title}>
      {menuGroups(features, administrator, mayAdd || hasComputers).map((group) => <Group key={group.key} group={group} current={current} />)}
      <Button look="quiet" icon="out" className="side-link sign-out" needsServer onClick={() => void attempt(leave)}>{strings.menu.signOut}</Button>
      {unsaved.length > 0 && (
        <ConfirmDialog danger title={strings.items.edit.signOutTitle} text={strings.items.edit.signOutText(unsaved)} action={strings.menu.signOut} onClose={() => setUnsaved([])} onConfirm={() => { setUnsaved([]); void attempt(signOut); }} />
      )}
    </nav>
  );
}

function Group({ group, current }: { group: MenuGroup; current: EntryKey | null }) {
  const waiting = useWaiting();
  const id = useId();
  return (
    <>
      <h2 id={id} className="section-title">{words.menuGroups[group.key]}</h2>
      <ul aria-labelledby={id}>
        {group.entries.map(({ key, icon, label, to }) => (
          <li key={key}>
            <a id={linkId(key)} className="side-link" href={routeAddress(to)} aria-current={key === current ? "page" : undefined}>
              <Icon name={icon} /><span className="row-title">{label}</span>
              {key === "jobs" && waiting.jobs > 0 && <Badge tone="warn">{strings.jobs.waitingCount(waiting.jobs)}</Badge>}
              {key === "memory" && waiting.memory > 0 && <Badge tone="accent">{strings.memory.count(waiting.memory)}</Badge>}
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}
