import type { OwnHelper } from "@newharness/protocol";
import { useState } from "react";
import { pickFiles, useHostBlock } from "../host.ts";
import { attempt } from "../state/calls.ts";
import { deleteHelper, type ReadHelper, readHelper, saveHelper, updateHelper, useHelpers } from "../state/helpers.ts";
import { projects } from "../state/projects.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { workspaces } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { Switch } from "../ui/field.tsx";
import { formatTokens } from "../ui/format.ts";
import { ActionButton, Badge, Loading, Notice } from "../ui/parts.tsx";
import { MenuItem, Popover } from "../ui/popover.tsx";
import { HelperForm } from "./helper-form.tsx";
import { modelOf, rightsOf } from "./helper-facts.tsx";
import { LookDialog } from "./look-dialog.tsx";
import { LookAtOffer, type Offerable, OfferDialog, OfferLists, useMayOffer, useMyOffer } from "./offers.tsx";
import "../styles/helpers.css";

const words = strings.helpers;
const sources = Object.keys(words.groups) as OwnHelper["source"][];
const included = Object.keys(words.about) as (keyof typeof words.about)[];
const mostBytes = 32 * 1024;
const manyHelpers = 9;

export function HelpersScreen() {
  const { list, atOnce } = useHelpers();
  const [writing, setWriting] = useState(false);
  // Kept here and not in the row, which moves when a helper is given to a project.
  const [open, setOpen] = useState<ReadHelper | null>(null);
  const placeOf = usePlaces();
  const noFile = useHostBlock("pick-file");
  const add = async (): Promise<void> => {
    const [file] = await pickFiles({ accept: ".md" });
    if (!file) return;
    if (file.size > mostBytes) return showToast("error", words.tooLarge);
    let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()); } catch { return showToast("error", words.notText); }
    await attempt(async () => showToast("info", words.saved((await saveHelper({ text })).name)));
  };
  return (
    <>
      <section className="part" aria-label={strings.settings.sections.helpers}>
        <p>{words.lead}</p>
        <div className="part-actions">
          <Button look="primary" icon="plus" needsServer onClick={() => setWriting(true)}>{words.create}</Button>
          <ActionButton icon="up" hint={words.addHint} blocked={noFile} action={add}>{words.addFile}</ActionButton>
        </div>
        {atOnce >= manyHelpers && <Notice tone="warn">{words.many}</Notice>}
      </section>
      {!list ? <Loading /> : sources.map((source) => {
        const group = list.filter((helper) => helper.source === source).toSorted((a, b) => Number(b.pinned) - Number(a.pinned) || a.name.localeCompare(b.name));
        if (!group.length && source !== "user") return null;
        return (
          <section key={source} className="part" aria-label={words.groups[source]}>
            <div className="part-head"><h2>{words.groups[source]}</h2></div>
            {group.length ? <ul className="rows">{group.map((helper) => <HelperRow key={helper.id} helper={helper} onOpen={setOpen} />)}</ul> : <p className="empty">{words.empty}</p>}
          </section>
        );
      })}
      {list && <OfferLists className="part" kind="helper" have={list.filter(isOwn).map(offerableOf)} />}
      <section className="part" aria-label={words.included}>
        <div className="part-head"><h2>{words.included}</h2></div>
        <ul className="rows">{included.map((name) => <li key={name} className="row-card"><div className="row-main"><h3>{name}</h3><p className="skill-text">{words.about[name]}</p></div></li>)}</ul>
      </section>
      {writing && <HelperForm from={null} onClose={() => setWriting(false)} />}
      {open && (isOwn(open.helper) ? <HelperForm from={open} onClose={() => setOpen(null)} /> : <LookDialog from={open} place={placeOf(open.helper)} onClose={() => setOpen(null)} />)}
    </>
  );
}

const isOwn = ({ source }: OwnHelper): boolean => source === "user" || source === "project";
const offerableOf = ({ id, name, hash }: OwnHelper): Offerable => ({ kind: "helper", id, name, hash });
/** Where a helper lies, in words. Empty for the person's own. */
function usePlaces(): (helper: OwnHelper) => string {
  const inProjects = useStore(projects, ({ list }) => list);
  const inWorkspaces = useStore(workspaces, ({ list }) => list);
  return ({ source, placeId }) => {
    const named = (list: { id: string; name: string }[] | null): string => list?.find(({ id }) => id === placeId)?.name ?? "";
    switch (source) {
      case "user": return "";
      case "project": return words.inProject(named(inProjects));
      case "workspace": return words.inWorkspace(named(inWorkspaces));
      case "plugin": return words.aPlugin;
      case "everyone": return words.administrator;
    }
  };
}

function HelperRow({ helper, onOpen }: { helper: OwnHelper; onOpen: (read: ReadHelper) => void }) {
  const { id, name, description, enabled, pinned, shadowedBy, changed, problem, warnings, unused, tokens, tools } = helper;
  const [removing, setRemoving] = useState(false);
  const [offering, setOffering] = useState(false);
  const mayOffer = useMayOffer();
  const offered = useMyOffer(offerableOf(helper));
  const place = usePlaces()(helper);
  const own = isOwn(helper);
  const look = (): Promise<unknown> => attempt(async () => onOpen(await readHelper(helper)));
  // What somebody else wrote is switched on only beside its text.
  const turn = (on: boolean): Promise<unknown> => (on && !own ? look() : attempt(() => updateHelper({ id, enabled: on })));
  const remove = async (): Promise<void> => { await attempt(() => deleteHelper(id)); setRemoving(false); };
  return (
    <li className="row-card">
      <div className="row-main">
        <h3>{name}</h3>
        {description && <p className="skill-text">{description}</p>}
        {problem ? <p className="problem">{problem}</p> : <p className="facts">{place && <span>{place}</span>}<span>{rightsOf(helper)}</span>{tools.includes("call_tool") && <span>{words.rights.mcp}</span>}<span>{modelOf(helper)}</span><span>{words.tokens(formatTokens(tokens))}</span></p>}
        {unused.length > 0 && <p className="help">{words.unused(unused.join(", "))}</p>}
        <p className="badges">
          {changed && <Badge tone="warn">{words.changed}</Badge>}
          {helper.offer?.newer && <Badge tone="warn">{strings.offers.newer}</Badge>}
          {pinned && <Badge tone="accent">{strings.skills.pinned}</Badge>}
          {shadowedBy && <Badge tone="warn">{strings.skills.shadowed(words.groups[shadowedBy as OwnHelper["source"]] ?? shadowedBy)}</Badge>}
          {warnings.length > 0 && <Badge tone="warn">{strings.skills.warningCount(warnings.length)}</Badge>}
        </p>
      </div>
      <div className="row-actions">
        {helper.offer?.newer && <LookAtOffer newer offer={{ id: helper.offer.id, kind: "helper", name }} />}
        {!own && <ActionButton small look="quiet" aria-label={words.lookAt(name)} action={look}>{words.look}</ActionButton>}
        <ActionButton small look="quiet" icon="pin" aria-pressed={pinned} aria-label={`${strings.skills.pin} ${name}`} blocked={problem || null} action={() => attempt(() => updateHelper({ id, pinned: !pinned }))}>{pinned ? strings.skills.unpin : strings.skills.pin}</ActionButton>
        <Switch hideLabel label={strings.skills.enable(name)} checked={enabled} blocked={problem || null} onChange={turn} />
        {own && (
          <Popover menu label={words.more(name)} button={{ icon: "more", look: "quiet", small: true, "aria-label": words.more(name) }}>
            {(close) => (
              <>
                <MenuItem icon="edit" onSelect={() => { close(); void look(); }}>{strings.edit}</MenuItem>
                {mayOffer && <MenuItem icon="people" blocked={problem || null} onSelect={() => { close(); setOffering(true); }}>{offered ? strings.offers.renew : strings.offers.offer}</MenuItem>}
                <MenuItem icon="close" danger onSelect={() => { close(); setRemoving(true); }}>{words.delete}</MenuItem>
              </>
            )}
          </Popover>
        )}
      </div>
      {offering && <OfferDialog what={offerableOf(helper)} before={offered} onClose={() => setOffering(false)} />}
      {removing && <ConfirmDialog danger title={words.deleteTitle(name)} text={words.deleteText} action={words.delete} onClose={() => setRemoving(false)} onConfirm={() => void remove()} />}
    </li>
  );
}
