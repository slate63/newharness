import type { Hook } from "@newharness/protocol";
import { useState } from "react";
import { attempt } from "../state/calls.ts";
import { deleteHook, readHook, type ReadHook, updateHook, useHooks } from "../state/hooks.ts";
import { projects } from "../state/projects.ts";
import { useStore } from "../state/store.ts";
import { workspaces } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { Switch } from "../ui/field.tsx";
import { ActionButton, Badge, Loading } from "../ui/parts.tsx";
import { MenuItem, Popover } from "../ui/popover.tsx";
import { hostOf } from "./agree-card.tsx";
import { HookDialog } from "./hook-dialog.tsx";
import { LookDialog } from "./look-dialog.tsx";
import "../styles/hooks.css";

const words = strings.hooks;
const sources = Object.keys(words.groups) as Hook["source"][];
type Open = { hook: Hook; read?: ReadHook };

export function HooksScreen() {
  const list = useHooks();
  const [writing, setWriting] = useState(false);
  // Kept here and not in the row, which moves when a hook is given to a project.
  const [open, setOpen] = useState<Open | null>(null);
  const placeOf = usePlaces();
  return (
    <>
      <section className="part" aria-label={words.title}>
        <p>{words.lead}</p>
        <div className="part-actions"><Button look="primary" icon="plus" needsServer onClick={() => setWriting(true)}>{words.create}</Button></div>
      </section>
      {!list ? <Loading /> : sources.map((source) => {
        const group = list.filter((hook) => hook.source === source);
        if (!group.length && source !== "user") return null;
        return (
          <section key={source} className="part" aria-label={words.groups[source]}>
            <div className="part-head"><h2>{words.groups[source]}</h2></div>
            {group.length ? <ul className="rows">{group.map((hook) => <HookRow key={hook.id} hook={hook} place={placeOf(hook)} onOpen={setOpen} />)}</ul> : <p className="empty">{words.empty}</p>}
          </section>
        );
      })}
      {writing && <HookDialog hook={null} onClose={() => setWriting(false)} />}
      {open && (open.read ? <LookDialog hook={open.hook} read={open.read} place={placeOf(open.hook)} onClose={() => setOpen(null)} /> : <HookDialog hook={open.hook} onClose={() => setOpen(null)} />)}
    </>
  );
}

/** Where a hook lies, in words. Empty for the person's own. */
function usePlaces(): (hook: Hook) => string {
  const inProjects = useStore(projects, ({ list }) => list);
  const inWorkspaces = useStore(workspaces, ({ list }) => list);
  return ({ source, placeId }) => {
    const named = (list: { id: string; name: string }[] | null): string => list?.find(({ id }) => id === placeId)?.name ?? "";
    switch (source) {
      case "user": return "";
      case "project": return words.inProject(named(inProjects));
      case "workspace": return words.inWorkspace(named(inWorkspaces));
      case "plugin": return words.aPlugin;
    }
  };
}

/** What a hook does, in one line. */
function doingOf({ point, action, tools, pattern }: Hook): string {
  const which = tools.map((tool) => strings.tools.names[tool] ?? tool).join(", ") || words.everyTool;
  if (action.kind === "refuse") return words.refuses(which, pattern);
  const does = action.kind === "helper" ? words.does.helper(action.helper) : action.kind === "address" ? words.does.address(hostOf(action.url)) : words.does[action.kind];
  return point === "before-tool" || point === "after-tool" ? `${does}: ${words.around(which, pattern)}` : does;
}

function HookRow({ hook, place, onOpen }: { hook: Hook; place: string; onOpen: (open: Open) => void }) {
  const { id, name, point, enabled, state, why, changed, unused, source, action } = hook;
  const [removing, setRemoving] = useState(false);
  const own = source === "user" || source === "project";
  const isBroken = state === "unusable";
  const look = (): Promise<unknown> => attempt(async () => onOpen({ hook, read: await readHook(id) }));
  const remove = async (): Promise<void> => { await attempt(() => deleteHook(id)); setRemoving(false); };
  return (
    <li className="row-card">
      <div className="row-main">
        <h3>{name}</h3>
        <p className="facts"><span>{words.points[point]}</span>{!(isBroken && action.kind === "command" && !action.command) && <span>{doingOf(hook)}</span>}{place && <span>{place}</span>}</p>
        {isBroken && <p className="problem">{why}</p>}
        {unused.length > 0 && <p className="help">{words.unused(unused.join(", "))}</p>}
        {state === "needs-agreement" && <p className="badges"><Badge tone="warn">{changed ? words.changed : words.needsLook}</Badge></p>}
      </div>
      <div className="row-actions">
        {state === "needs-agreement" ? <ActionButton small action={look}>{words.lookAndAgree}</ActionButton> : (
          <>
            {!own && <ActionButton small look="quiet" aria-label={words.lookAt(name)} action={look}>{words.look}</ActionButton>}
            <Switch hideLabel label={words.switchOn(name)} checked={enabled} blocked={isBroken && !enabled ? why : null} onChange={(on) => attempt(() => updateHook(id, on))} />
          </>
        )}
        {own && (
          <Popover menu label={words.more(name)} button={{ icon: "more", look: "quiet", small: true, "aria-label": words.more(name) }}>
            {(close) => (
              <>
                <MenuItem icon="edit" onSelect={() => { close(); onOpen({ hook }); }}>{strings.edit}</MenuItem>
                <MenuItem icon="close" danger onSelect={() => { close(); setRemoving(true); }}>{words.delete}</MenuItem>
              </>
            )}
          </Popover>
        )}
      </div>
      {removing && <ConfirmDialog danger title={words.deleteTitle(name)} text={words.deleteText} action={words.delete} onClose={() => setRemoving(false)} onConfirm={() => void remove()} />}
    </li>
  );
}
