import type { Connector, ConnectorDraft, Service } from "@newharness/protocol";
import { useRef, useState } from "react";
import { pickFiles, useHostBlock } from "../host.ts";
import { uploadBundle } from "../protocol-client.ts";
import { call } from "../state/calls.ts";
import { putConnector } from "../state/connectors.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { useAttemptHere } from "../ui/attempt-here.tsx";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { TextArea, TextField } from "../ui/field.tsx";
import { ActionButton, Notice } from "../ui/parts.tsx";
import { DefinitionForm } from "./definition-form.tsx";
import { InsteadNotice } from "./instead.tsx";
import { draftParams, nameIsValid, whereItRuns } from "./form.ts";
import { runOn, RunsOnNew } from "./runs-on.tsx";
import { SharingFields, useSharing } from "./scope.tsx";
import { ServicePage, ServiceStart } from "./service-page.tsx";
import { ServicePicker } from "./service-picker.tsx";

const words = strings.connectors;
const wayNames = { service: strings.services.choose, ...words.ways };
type Way = keyof typeof wayNames;
const ways = Object.keys(wayNames) as Way[];

export function AddConnectorDialog({ onClose }: { onClose: () => void }) {
  const [way, setWay] = useState<Way>("service");
  const [drafts, setDrafts] = useState<ConnectorDraft[] | null>(null);
  const [picked, setPicked] = useState<Service | null>(null);
  const [added, setAdded] = useState<{ id: string; service: Service } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  // Those that were found beside the one a service replaced can still be saved.
  const more = drafts !== null && drafts.length > 1;
  const finish = (saved: Connector[]): void => {
    for (const each of saved) showToast("info", words.saved(each.name));
    onClose();
  };
  /** Back to the row the person came from. */
  const back = (): void => {
    const id = picked?.id;
    setPicked(null);
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-service="${id}"]`)?.focus());
  };
  const start = added && <ServiceStart id={added.id} service={added.service} onClose={more ? () => { setAdded(null); setPicked(null); } : onClose} />;
  const page = picked && <ServicePage service={picked} onBack={back} backLabel={drafts ? strings.back : undefined} onClose={onClose} onSaved={({ id }) => setAdded({ id, service: picked })} />;
  if (start && !more) return start;
  return (
    <Dialog wide title={words.add} onClose={onClose}>
      {drafts ? <><div className="service-list" hidden={picked !== null}><Drafts drafts={drafts} onService={setPicked} onClose={onClose} onSaved={finish} /></div>{!added && page}{start}</> : (
        <>
          {!picked && <div className="segments" role="group" aria-label={words.waysLabel}>{ways.map((each) => <Button key={each} small aria-pressed={each === way} onClick={() => setWay(each)}>{wayNames[each]}</Button>)}</div>}
          {/* Kept while one of its services is shown, with what was searched for. */}
          {way === "service" && <div ref={list} className="service-list" hidden={picked !== null}><ServicePicker onPick={setPicked} /></div>}
          {page}
          {(way === "remote" || way === "program") && <div className="service-list" hidden={picked !== null}><DefinitionForm key={way} type={way} onClose={onClose} onSaved={(saved) => finish([saved])} onDraft={(draft) => setDrafts([draft])} onService={setPicked} /></div>}
          {way === "config" && <ReadConfig onFound={setDrafts} onClose={onClose} />}
          {way === "bundle" && <ReadBundle onFound={(draft) => setDrafts([draft])} onClose={onClose} />}
        </>
      )}
    </Dialog>
  );
}

function ReadConfig({ onFound, onClose }: { onFound: (drafts: ConnectorDraft[]) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const [problem, attempt] = useAttemptHere();
  const noFile = useHostBlock("pick-file");
  const read = (source: string): Promise<unknown> => attempt(async () => onFound(await call("connectors.readConfig", { text: source })));
  const pick = async (): Promise<void> => {
    const [file] = await pickFiles({ accept: ".json,application/json" });
    if (file) await read(await file.text());
  };
  return (
    <>
      <p className="help">{words.configHelp}</p>
      <div><ActionButton icon="up" blocked={noFile} busyLabel={words.reading} action={pick}>{words.configPick}</ActionButton></div>
      <TextArea label={words.configPaste} className="mono" rows={8} spellCheck={false} maxLength={500_000} value={text} onChange={setText} placeholder={'{ "mcpServers": { } }'} />
      {problem}
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" blocked={text.trim() ? null : strings.passwords.required} busyLabel={words.reading} action={() => read(text)}>{words.readConfig}</ActionButton>
      </div>
    </>
  );
}

function ReadBundle({ onFound, onClose }: { onFound: (draft: ConnectorDraft) => void; onClose: () => void }) {
  const [problem, attempt] = useAttemptHere();
  const noFile = useHostBlock("pick-file");
  const pick = async (): Promise<void> => {
    const [file] = await pickFiles({ accept: ".mcpb,.dxt" });
    if (file) await attempt(async () => onFound(await uploadBundle(file)));
  };
  return (
    <>
      <p className="help">{words.bundleHelp}</p>
      {problem}
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" icon="up" blocked={noFile} busyLabel={words.reading} action={pick}>{words.bundlePick}</ActionButton>
      </div>
    </>
  );
}

type Chosen = { draft: ConnectorDraft; include: boolean; name: string; values: Record<string, string>; /** The computer that is to run it, or null for the server. */ device: string | null };

/** What a config file or bundle holds, before anything is saved. */
export function Drafts({ drafts, onService, onClose, onSaved, isPicked = false }: { drafts: ConnectorDraft[]; /** Whether the person came here for exactly this one. */ isPicked?: boolean; onService: (service: Service) => void; onClose: () => void; onSaved: (saved: Connector[]) => void }) {
  const [list, setList] = useState<Chosen[]>(() => drafts.map((draft) => ({ draft, include: true, name: draft.name, values: Object.fromEntries(draft.wanted.map((want) => [want.name, want.initial])), device: null })));
  const [sharing, setSharing] = useSharing(null);
  const [saved, setSaved] = useState<Connector[]>([]);
  const [problem, attempt] = useAttemptHere();
  const change = (index: number, next: Partial<Chosen>): void => setList((all) => all.map((each, at) => (at === index ? { ...each, ...next } : each)));
  const chosen = list.filter((each) => each.include);
  const blocked = chosen.length === 0 ? words.chooseOne : chosen.some((each) => !nameIsValid(each.name.trim())) ? words.nameProblem : null;
  const save = async (): Promise<void> => {
    const done = [...saved];
    for (const each of chosen) {
      const made = await attempt(() => call("connectors.save", draftParams(each.draft, each.name, each.values, sharing.scope, sharing.sharedCredential)));
      // Those already saved leave the list, so trying again does not save them twice.
      if (!made) return setSaved(done);
      putConnector(made);
      if (each.device !== null) await runOn(made.id, each.device);
      done.push(made);
      setList((all) => all.filter((other) => other.draft !== each.draft));
    }
    onSaved(done);
  };
  return (
    <>
      {!isPicked && <p>{words.found(list.length)}</p>}
      {list.map((each, index) => (
        <article key={each.draft.name} className="draft" aria-label={each.draft.name}>
          {drafts.length > 1 && <label className="radio"><input type="checkbox" checked={each.include} onChange={(event) => change(index, { include: event.target.checked })} />{words.include(each.draft.name)}</label>}
          {each.include && (
            <>
              {each.draft.description && <p>{each.draft.description}</p>}
              <pre className="subject" tabIndex={0}><code>{each.draft.transport.type === "remote" ? each.draft.transport.url : whereItRuns(each.draft.transport)}</code></pre>
              {each.draft.warnings.length > 0 && <Notice tone="warn"><strong>{words.warnings}</strong><ul className="plain-list">{each.draft.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></Notice>}
              {/* What replaces one of several takes its place, so that one is not saved too. */}
              {each.draft.instead && <InsteadNotice instead={each.draft.instead} onService={(service) => { if (drafts.length > 1) change(index, { include: false }); onService(service); }} />}
              {each.draft.transport.type === "program" && <RunsOnNew device={each.device} onChoose={(device) => change(index, { device })} replaced={Boolean(each.draft.instead)} />}
              <TextField label={words.name} value={each.name} onChange={(name) => change(index, { name })} maxLength={60} problem={nameIsValid(each.name.trim()) ? null : words.nameProblem} />
              {each.draft.wanted.map((want) => (
                <TextField
                  key={want.name} label={want.required ? `${want.title} (${words.required})` : want.title} help={want.help} type={want.secret ? "password" : "text"} autoComplete="off" spellCheck={false} maxLength={20_000}
                  value={each.values[want.name] ?? ""} onChange={(value) => change(index, { values: { ...each.values, [want.name]: value } })}
                />
              ))}
              {each.draft.wanted.some((want) => want.secret) && <p className="help">{words.secretHelp}</p>}
            </>
          )}
        </article>
      ))}
      <SharingFields sharing={sharing} onChange={setSharing} />
      {problem}
      <div className="dialog-actions dialog-actions-stay">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" blocked={blocked} busyLabel={strings.saving} action={save}>{isPicked ? words.addThis : words.saveMany(chosen.length)}</ActionButton>
      </div>
    </>
  );
}
