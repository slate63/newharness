import type { Connection, ConnectionModel, ModelRef, ModelRoles, Params, Result } from "@newharness/protocol";
import { useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { dropConnection, findModel, models, nameAmong, putConnection, putModel } from "../state/models.ts";
import { useFeature, useIsAdministrator } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { useLengthCheck } from "../state/check-lengths.ts";
import { contextFacts, mayEnterLength } from "../state/context-length.ts";
import { formatWindow } from "../ui/format.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog, Dialog } from "../ui/dialog.tsx";
import { SelectField, Switch, TextField } from "../ui/field.tsx";
import { Icon } from "../ui/icons.tsx";
import { ActionButton, Badge, Loading, Notice } from "../ui/parts.tsx";
import { ConnectionDialog } from "./connection-dialog.tsx";
import { Part } from "./part.tsx";

const words = strings.models;

export function ModelSettings() {
  const administrator = useIsAdministrator();
  const { connections, roles } = useStore(models);
  const personal = useFeature("personal-connections");
  const [adding, setAdding] = useState(false);
  if (!connections || !roles) return <Loading />;
  return (
    <>
      <Part title={words.connections} help={words.connectionsHelp} action={(administrator || personal) && <Button icon="plus" small needsServer onClick={() => setAdding(true)}>{words.add}</Button>}>
        {connections.length === 0 && <p className="empty">{words.none}</p>}
        {connections.map((connection) => <ConnectionCard key={connection.id} connection={connection} editable={administrator || connection.scope === "personal"} />)}
      </Part>
      {administrator && <Part title={words.roles} help={words.rolesHelp}><Roles connections={connections} roles={roles} /></Part>}
      {adding && <ConnectionDialog connection={null} onClose={() => setAdding(false)} />}
    </>
  );
}

function ConnectionCard({ connection, editable }: { connection: Connection; editable: boolean }) {
  const [dialog, setDialog] = useState<"edit" | "delete" | null>(null);
  const { id, name, kind, address, scope, enabled, hasKey, machine, problem } = connection;
  useLengthCheck(id, undefined, connection.models.some((model) => model.purpose === "chat" && !model.contextSize));
  const test = (): Promise<unknown> =>
    attempt(async () => {
      const tested = await call("models.refresh", { id });
      putConnection(tested);
      showToast(tested.problem ? "error" : "info", tested.problem ?? words.testOk(tested.models.length));
    });
  const remove = (): Promise<unknown> =>
    attempt(async () => {
      await call("models.deleteConnection", { id });
      dropConnection(id);
    });
  return (
    <article className="connection" aria-label={name}>
      <header>
        <div>
          <h3>{name} {!enabled && <Badge tone="warn">{words.disabled}</Badge>}</h3>
          <p className="facts"><span>{words.kinds[kind]}</span><span className="mono">{address}</span><span>{scope === "shared" ? words.shared : words.personal}</span>{hasKey && <span>{words.hasKey}</span>}</p>
        </div>
        <div className="row-actions">
          <ActionButton small busyLabel={words.testing} action={test}>{words.test}</ActionButton>
          {editable && <Button small needsServer onClick={() => setDialog("edit")}>{strings.edit}</Button>}
          {editable && <Button small needsServer onClick={() => setDialog("delete")}>{words.delete}</Button>}
        </div>
      </header>
      <p className="receives"><Icon name="network" size={16} />{words.receives(machine)}</p>
      {problem && <Notice tone="error">{problem}</Notice>}
      {connection.models.length === 0 ? <p className="empty">{words.noModels}</p> : (
        <ul className="rows" aria-label={words.list(name)}>{connection.models.map((model) => <ModelRow key={model.id} connectionId={id} byHand={model.contextByHand !== null || connection.custom.contextSize !== null} model={model} editable={editable} />)}</ul>
      )}
      {editable && mayEnterLength(connection) && <p className="help">{words.length.enter}</p>}
      {dialog === "edit" && <ConnectionDialog connection={connection} onClose={() => setDialog(null)} />}
      {dialog === "delete" && <ConfirmDialog danger title={words.deleteTitle} text={words.deleteText(name)} action={words.delete} onClose={() => setDialog(null)} onConfirm={() => void remove().then(() => setDialog(null))} />}
    </article>
  );
}

const ability = (name: string, value: boolean | null): string => `${name}: ${value === null ? words.unknown : value ? words.supports : words.lacks}`;

function ModelRow({ connectionId, byHand, model, editable }: { connectionId: string; byHand: boolean; model: ConnectionModel; editable: boolean }) {
  const [adjusting, setAdjusting] = useState(false);
  // The whole name, because here it matters what exactly the program is asked for.
  const name = model.id;
  const ref: ModelRef = { connectionId, model: model.id };
  const probe = (): Promise<unknown> => attempt(async () => putModel(connectionId, await call("models.probe", ref)));
  // Asked by hand, so the program is asked at once, and the answer is said in words also when it changes nothing on the page.
  const checkLength = (): Promise<unknown> => attempt(async () => {
    await call("models.checkLengths", { id: connectionId, model: model.id, now: true });
    const connections = await call("models.connections", {});
    for (const connection of connections) putConnection(connection);
    const now = findModel(connections, ref)?.model;
    showToast("info", now?.contextSize ? words.length.found(formatWindow(now.contextSize)) : now?.contextMaximum ? words.length.onlyMost(formatWindow(now.contextMaximum)) : words.length.notFound);
  });
  const lengthFacts = model.purpose === "chat" ? [...contextFacts(model, byHand), ...(model.listedAs ? [words.length.listedAs(model.listedAs)] : [])] : [];
  return (
    <li className="row-card">
      <div className="row-main">
        <p className="download-name">{name}</p>
        <p className="facts">
          {model.purpose !== "chat" ? <span>{words.purposes[model.purpose]}</span> : (
            <>
              <span>{ability(words.tools, model.tools)}</span><span>{ability(words.reasoning, model.reasoning)}</span><span>{ability(words.vision, model.vision)}</span>
              <span title={words.cacheHelp}>{words.cache[model.cache]}</span>
            </>
          )}
        </p>
        {lengthFacts.length > 0 && <p className="facts">{lengthFacts.map((fact) => <span key={fact}>{fact}</span>)}</p>}
        {model.detail && <p className="help">{model.detail}</p>}
      </div>
      <div className="row-actions">
        {model.purpose === "chat" && !byHand && <ActionButton small look="quiet" busyLabel={words.length.checking} action={checkLength}>{words.length.check}</ActionButton>}
        {editable && model.purpose === "chat" && (
          <>
            <ActionButton small look="quiet" busyLabel={words.probing} action={probe}>{words.probe}</ActionButton>
            <Button small look="quiet" needsServer onClick={() => setAdjusting(true)}>{words.adjust}</Button>
            <Switch hideLabel label={words.showModel(name)} checked={!model.hidden} onChange={(shown) => attempt(async () => putModel(connectionId, await call("models.updateModel", { ref, hidden: !shown })))} />
          </>
        )}
      </div>
      {adjusting && <AdjustDialog modelRef={ref} model={model} onClose={() => setAdjusting(false)} />}
    </li>
  );
}

type SamplingName = keyof ConnectionModel["sampling"];
const bounds: Record<SamplingName, { min: number; max: number; step: number }> = {
  temperature: { min: 0, max: 3, step: 0.05 }, top_p: { min: 0, max: 1, step: 0.01 }, top_k: { min: 0, max: 1000, step: 1 }, min_p: { min: 0, max: 1, step: 0.01 }, presence_penalty: { min: -2, max: 2, step: 0.05 },
};
const samplingNames = Object.keys(bounds) as SamplingName[];

function AdjustDialog({ modelRef, model, onClose }: { modelRef: ModelRef; model: ConnectionModel; onClose: () => void }) {
  // Only what the person changes, because that counts from then on, whatever the program says. It may say something else while this is open.
  const [vision, setVision] = useState<boolean>();
  const [length, setLength] = useState(model.contextByHand?.toString() ?? "");
  const contextByHand = length.trim() === "" ? null : Number(length);
  const badLength = contextByHand !== null && !(Number.isInteger(contextByHand) && contextByHand >= 1024 && contextByHand <= 10_000_000) ? strings.server.number("1024", "10000000") : null;
  // What the program says, for comparison. With a length set by hand the length in force is that one, so only the maximum is known here.
  const stated = model.contextByHand === null && model.contextSize ? words.length.said(formatWindow(model.contextSize)) : model.contextMaximum ? words.length.saidMost(formatWindow(model.contextMaximum)) : "";
  const [values, setValues] = useState(() => Object.fromEntries(samplingNames.map((name) => [name, model.sampling[name]?.toString() ?? ""])) as Record<SamplingName, string>);
  const problemWith = (name: SamplingName): string | null => {
    const text = values[name].trim();
    const { min, max, step } = bounds[name];
    const value = Number(text);
    return text === "" || (value >= min && value <= max && (step < 1 || Number.isInteger(value))) ? null : strings.server.number(String(min), String(max));
  };
  const wrong = badLength !== null || samplingNames.some((name) => problemWith(name));
  const save = (): Promise<unknown> =>
    attempt(async () => {
      const sampling = Object.fromEntries(samplingNames.flatMap((name) => (values[name].trim() === "" ? [] : [[name, Number(values[name])]])));
      putModel(modelRef.connectionId, await call("models.updateModel", { ref: modelRef, ...(vision === undefined ? {} : { vision }), sampling, contextByHand }));
      onClose();
    });
  return (
    <Dialog title={model.id} onClose={onClose}>
      <Switch label={words.visionFlag} checked={vision ?? model.vision} onChange={(sees) => setVision(sees === model.vision ? undefined : sees)} />
      <TextField label={words.length.box} inputMode="numeric" value={length} onChange={setLength} help={`${words.length.boxHelp}${stated ? ` ${stated}` : ""}`} problem={badLength} />
      <h3>{words.sampling}</h3>
      <p className="help">{words.samplingHelp}</p>
      <div className="grid-two">
        {samplingNames.map((name) => (
          <TextField key={name} label={words.samplingNames[name]} type="number" {...bounds[name]} value={values[name]} problem={problemWith(name)} onChange={(value) => setValues((all) => ({ ...all, [name]: value }))} />
        ))}
      </div>
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" blocked={wrong ? strings.errors.unknown : null} action={save}>{strings.save}</ActionButton>
      </div>
    </Dialog>
  );
}

export const encode = (ref: ModelRef | null): string => (ref ? JSON.stringify([ref.connectionId, ref.model]) : "");
export function decode(value: string): ModelRef | null {
  if (!value) return null;
  const [connectionId, model] = JSON.parse(value) as [string, string];
  return { connectionId, model };
}

function Roles({ connections, roles }: { connections: Connection[]; roles: ModelRoles }) {
  // Everyone uses these, so only shared connections qualify.
  const shared = connections.filter((connection) => connection.scope === "shared" && connection.enabled);
  const choose = (change: Params<"models.setRoles">): void =>
    void attempt(async () => {
      const saved = await call("models.setRoles", change);
      models.set((state) => ({ ...state, roles: saved }));
    });
  const options = (purpose: ConnectionModel["purpose"], chosen: ModelRef | null) => (
    <>
      <option value="">{words.unassigned}</option>
      {chosen && !findModel(shared, chosen) && <option value={encode(chosen)}>{chosen.model}</option>}
      {shared.map((connection) => {
        const list = connection.models.filter((model) => model.purpose === purpose);
        return list.length > 0 && <optgroup key={connection.id} label={connection.name}>{list.map((model) => <option key={model.id} value={encode({ connectionId: connection.id, model: model.id })}>{nameAmong(model.id, connection.models)}</option>)}</optgroup>;
      })}
    </>
  );
  const canSpeech = shared.some((connection) => connection.models.some(({ purpose }) => purpose === "transcription" || purpose === "speech"));
  return (
    <>
      <div className="grid-three">
        <SelectField label={words.main} help={words.mainHelp} value={encode(roles.main)} onChange={(value) => choose({ main: decode(value) })}>{options("chat", roles.main)}</SelectField>
        <SelectField label={words.utility} help={words.utilityHelp} value={encode(roles.utility)} onChange={(value) => choose({ utility: decode(value) })}>{options("chat", roles.utility)}</SelectField>
        <SelectField label={words.embeddingRole} help={words.embeddingHelp} value={encode(roles.embedding)} onChange={(value) => choose({ embedding: decode(value) })}>{options("embedding", roles.embedding)}</SelectField>
      </div>
      <h3>{words.speech}</h3>
      {!canSpeech && !roles.transcription && !roles.speech && <p className="help">{words.noSpeech}</p>}
      <div className="grid-two">
        <SelectField label={words.listening} help={words.listeningHelp} value={encode(roles.transcription)} onChange={(value) => choose({ transcription: decode(value) })}>{options("transcription", roles.transcription)}</SelectField>
        <SelectField label={words.speaking} help={words.speakingHelp} value={encode(roles.speech)} onChange={(value) => choose({ speech: decode(value) })}>{options("speech", roles.speech)}</SelectField>
      </div>
      {(roles.transcription ?? roles.speech) && <SpeechTest key={encode(roles.transcription) + encode(roles.speech)} />}
    </>
  );
}

/** Tries the chosen models with a sentence of the server's own. */
function SpeechTest() {
  const [result, setResult] = useState<Result<"voice.test"> | null>(null);
  const test = (): Promise<unknown> => attempt(async () => {
    setResult(null);
    setResult(await call("voice.test", {}));
  });
  return (
    <>
      <div className="row-actions"><ActionButton small busyLabel={words.testing} action={test}>{words.testSpeech}</ActionButton></div>
      <div role="status">{result && (result.problem ? <Notice tone="error">{result.problem}</Notice> : <Notice tone="info">{words.speechResult(result)}</Notice>)}</div>
    </>
  );
}
