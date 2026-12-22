import type { Connection, ConnectionModel } from "@newharness/protocol";
import { useState } from "react";
import { ConnectionDialog } from "../settings/connection-dialog.tsx";
import { attempt, call } from "../state/calls.ts";
import { models, nameAmong, putConnection, setMainModel } from "../state/models.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ActionButton, Notice } from "../ui/parts.tsx";
import { ScreenHead } from "./conversation-screen.tsx";

const words = strings.addModel;

export function NoModelForMember() {
  return (
    <>
      <ScreenHead title={words.memberTitle} />
      <div className="screen-body"><Notice>{words.member}</Notice></div>
    </>
  );
}

/** First start for the administrator: connecting a model program, then choosing the one that answers. */
export function AddModel() {
  const connections = useStore(models, (state) => state.connections);
  const [dialog, setDialog] = useState(false);
  const found = (connections ?? []).filter((connection) => connection.enabled && chatModels(connection).length > 0);
  const silent = (connections ?? []).filter((connection) => connection.enabled && chatModels(connection).length === 0);
  return (
    <>
      <ScreenHead title={words.title} />
      <div className="screen-body">
        <p className="lead">{found.length > 0 ? words.chooseMain : words.lead}</p>
        {found.map((connection) => <ChooseMain key={connection.id} connection={connection} />)}
        {silent.map((connection) => <NothingFound key={connection.id} connection={connection} />)}
        {found.length === 0 && <ol className="steps">{words.steps.map((step) => <li key={step}>{step}</li>)}</ol>}
        <p><Button look={found.length > 0 ? "plain" : "primary"} icon="plus" needsServer onClick={() => setDialog(true)}>{found.length > 0 ? words.connectAnother : words.connect}</Button></p>
      </div>
      {dialog && <ConnectionDialog connection={null} onClose={() => setDialog(false)} />}
    </>
  );
}

const chatModels = (connection: Connection): ConnectionModel[] => connection.models.filter((model) => model.purpose === "chat");

function ChooseMain({ connection }: { connection: Connection }) {
  return (
    <section className="choose" aria-label={connection.name}>
      <h2>{connection.name}<small>{strings.chat.runsOn(connection.machine)}</small></h2>
      <ul className="rows">
        {chatModels(connection).map((model) => (
          <li key={model.id} className="row-card">
            <div className="row-main"><p className="download-name">{nameAmong(model.id, connection.models)}</p>{model.detail && <p className="help">{model.detail}</p>}</div>
            <ActionButton small look="primary" action={() => attempt(() => setMainModel({ connectionId: connection.id, model: model.id }))}>{words.use}</ActionButton>
          </li>
        ))}
      </ul>
    </section>
  );
}

const lookAgain = (connection: Connection): Promise<unknown> => attempt(async () => putConnection(await call("models.refresh", { id: connection.id })));

function NothingFound({ connection }: { connection: Connection }) {
  return (
    <Notice tone={connection.problem ? "error" : "warn"} action={<ActionButton small busyLabel={words.looking} action={() => lookAgain(connection)}>{words.lookAgain}</ActionButton>}>
      <strong>{connection.name}:</strong> {connection.problem ?? words.noneFound}
    </Notice>
  );
}
