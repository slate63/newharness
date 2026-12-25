import type { Catalogue, CatalogueEntry, Plugin, PluginPart } from "@newharness/protocol";
import { useState } from "react";
import { pickFiles, useHostBlock } from "../host.ts";
import { attempt } from "../state/calls.ts";
import { deleteCatalogue, goBack, lookForNewer, plugins, readCatalogue, removePlugin, saveCatalogue, stageAddress, stageFile, updatePlugin, usePlugins } from "../state/plugins.ts";
import { useIsAdministrator } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { useAttemptHere } from "../ui/attempt-here.tsx";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog, Dialog } from "../ui/dialog.tsx";
import { Switch, TextField } from "../ui/field.tsx";
import { formatAgo } from "../ui/format.ts";
import { ActionButton, Badge, Loading } from "../ui/parts.tsx";
import { MenuItem, Popover } from "../ui/popover.tsx";
import { PluginParts } from "./plugin-parts.tsx";
import { PluginScanDialog } from "./plugin-scan.tsx";
import "../styles/plugins.css";

const words = strings.plugins;

export function PluginsScreen() {
  const list = usePlugins();
  const [adding, setAdding] = useState(false);
  const noFile = useHostBlock("pick-file");
  const pick = async (): Promise<void> => { const [file] = await pickFiles({ accept: ".zip,.tar,.gz,.tgz" }); if (file) await stageFile(file); };
  return (
    <>
      <section className="part" aria-label={words.title}>
        <p>{words.lead}</p>
        <div className="part-actions">
          <ActionButton look="primary" icon="up" hint={words.addFileHint} blocked={noFile} busyLabel={words.looking} action={() => attempt(pick)}>{words.addFile}</ActionButton>
          <Button icon="link" needsServer onClick={() => setAdding(true)}>{words.addAddress}</Button>
        </div>
      </section>
      <section className="part" aria-label={words.installed}>
        <div className="part-head"><h2>{words.installed}</h2></div>
        {!list ? <Loading /> : list.length ? <ul className="rows">{list.map((plugin) => <PluginRow key={plugin.id} plugin={plugin} />)}</ul> : <p className="empty">{words.empty}</p>}
      </section>
      <Catalogues />
      {adding && <AddressDialog title={words.addressTitle} help={words.addressHelp} action={words.look} busy={words.looking} work={stageAddress} onClose={() => setAdding(false)} />}
      <PluginScanDialog />
    </>
  );
}

function AddressDialog({ title, help, action, busy, work, onClose }: { title: string; help: string; action: string; busy: string; work: (url: string) => Promise<void>; onClose: () => void }) {
  const [url, setUrl] = useState("");
  const [problem, attemptHere] = useAttemptHere();
  const send = (): Promise<unknown> => attemptHere(async () => { await work(url.trim()); onClose(); });
  return (
    <Dialog title={title} onClose={onClose}>
      <TextField label={words.address} help={help} type="url" inputMode="url" autoFocus maxLength={2000} value={url} onChange={setUrl} />
      {problem}
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" busyLabel={busy} blocked={url.trim() ? null : help} action={send}>{action}</ActionButton>
      </div>
    </Dialog>
  );
}

const kindsOf = (parts: readonly PluginPart[]): Parameters<typeof words.brings>[0] => {
  const kinds = { skill: 0, command: 0, helper: 0, hook: 0, "mcp-server": 0, other: 0 };
  for (const { type } of parts) kinds[type]++;
  return kinds;
};

function PluginRow({ plugin }: { plugin: Plugin }) {
  const { id, name, title, description, pluginVersion, commit, enabled, forAll, newer, before, parts, checkWeekly, checkedAt, canLook, from } = plugin;
  const [open, setOpen] = useState<"back" | "remove" | null>(null);
  const isAdministrator = useIsAdministrator();
  const mine = !forAll || isAdministrator, kinds = kindsOf(parts), close = (): void => setOpen(null);
  const look = (): Promise<unknown> => attempt(async () => { if (!(await lookForNewer(id))) showToast("info", words.none(name)); });
  const waiting = enabled && parts.some(({ state }) => state === "needs-agreement" || state === "needs-values");
  return (
    <li className="plugin-card">
      <div className="row-main">
        <h3>{title || name}</h3>
        {description && <p className="skill-text">{description}</p>}
        <p className="facts plugin-facts"><span>{[name, pluginVersion || commit?.slice(0, 7)].filter(Boolean).join(" ")}</span><span>{from}</span><span>{words.brings(kinds)}</span></p>
        <p className="badges">{forAll && <Badge>{words.everyone}</Badge>}{newer && <Badge tone="accent">{words.newer(newer)}</Badge>}{waiting && <Badge tone="warn">{words.is["needs-agreement"]}</Badge>}</p>
      </div>
      <div className="row-actions">
        {newer && mine && <ActionButton small busyLabel={words.looking} action={look}>{words.look}</ActionButton>}
        <Switch hideLabel label={words.switchOn(name)} checked={enabled} onChange={(on) => attempt(() => updatePlugin(id, { enabled: on }))} />
        {mine && (
          <Popover menu label={words.more(name)} button={{ icon: "more", look: "quiet", small: true, "aria-label": words.more(name) }}>
            {(shut) => (
              <>
                {canLook && <MenuItem icon="retry" onSelect={() => { shut(); void look(); }}>{words.lookNewer}</MenuItem>}
                {before && <MenuItem icon="rewind" onSelect={() => { shut(); setOpen("back"); }}>{words.back(before)}</MenuItem>}
                <MenuItem icon="close" danger onSelect={() => { shut(); setOpen("remove"); }}>{words.remove}</MenuItem>
              </>
            )}
          </Popover>
        )}
      </div>
      <details className="file">
        <summary>{words.parts}</summary>
        <PluginParts parts={parts} of={{ id }} heading="h4" />
        {canLook && mine && <Switch label={words.weekly} help={[words.weeklyHelp, checkedAt && `${words.lookedAt(formatAgo(checkedAt))}.`].filter(Boolean).join(" ")} checked={checkWeekly} onChange={(on) => attempt(() => updatePlugin(id, { checkWeekly: on }))} />}
      </details>
      {open === "back" && before && <ConfirmDialog title={words.backTitle(name, before)} text={words.backText} action={words.back(before)} onClose={close} onConfirm={() => { close(); void attempt(async () => { await goBack(id); showToast("info", words.wentBack(name)); }); }} />}
      {open === "remove" && <ConfirmDialog danger title={words.removeTitle(name)} text={[words.removeText(kinds, parts.filter(({ type }) => type === "mcp-server").map((part) => part.name)), forAll ? words.removeForAll : ""].filter(Boolean).join(" ")} action={words.remove} onClose={close} onConfirm={() => { close(); void attempt(() => removePlugin(id)); }} />}
    </li>
  );
}

function Catalogues() {
  const list = useStore(plugins, ({ catalogues }) => catalogues);
  const [adding, setAdding] = useState(false);
  return (
    <section className="part" aria-label={words.lists}>
      <div className="part-head"><div><h2>{words.lists}</h2><p className="help">{words.listsLead}</p></div><Button small icon="plus" needsServer onClick={() => setAdding(true)}>{words.addList}</Button></div>
      {list && (list.length ? <ul className="rows">{list.map((catalogue) => <CatalogueRow key={catalogue.id} catalogue={catalogue} />)}</ul> : <p className="empty">{words.noLists}</p>)}
      {adding && <AddressDialog title={words.listTitle} help={words.listHelp} action={words.add} busy={words.looking} work={saveCatalogue} onClose={() => setAdding(false)} />}
    </section>
  );
}

function CatalogueRow({ catalogue: { id, title, url, readAt, problem } }: { catalogue: Catalogue }) {
  const [entries, setEntries] = useState<CatalogueEntry[] | null>(null);
  const open = async (): Promise<void> => { setEntries(await readCatalogue(id)); };
  return (
    <li className="plugin-card">
      <div className="row-main">
        <h3>{title}</h3>
        <p className="facts plugin-facts"><span>{url}</span>{readAt && <span>{words.readAt(formatAgo(readAt))}</span>}</p>
        {problem && <p className="problem">{problem}</p>}
      </div>
      <div className="row-actions">
        <ActionButton small aria-expanded={entries !== null} aria-label={entries ? `${strings.close}: ${title}` : words.openList(title)} busyLabel={words.looking} action={() => (entries ? Promise.resolve(setEntries(null)) : attempt(open))}>{entries ? strings.close : words.open}</ActionButton>
        <ActionButton small look="quiet" icon="close" aria-label={words.removeList(title)} action={() => attempt(() => deleteCatalogue(id))}>{words.remove}</ActionButton>
      </div>
      {entries && (entries.length ? <ul className="rows plugin-entries">{entries.map((entry, index) => <EntryRow key={`${index} ${entry.name}`} entry={entry} />)}</ul> : <p className="empty">{words.emptyList}</p>)}
    </li>
  );
}

function EntryRow({ entry: { name, about, url, why } }: { entry: CatalogueEntry }) {
  return (
    <li className="row-card">
      <div className="row-main"><h4>{name}</h4>{about && <p className="help">{about}</p>}{why && <p className="help">{why}</p>}</div>
      {url !== null && <div className="row-actions"><ActionButton small aria-label={words.addPlugin(name)} busyLabel={words.looking} action={() => attempt(() => stageAddress(url))}>{words.add}</ActionButton></div>}
    </li>
  );
}
