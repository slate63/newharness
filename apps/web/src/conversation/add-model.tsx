import type { Connection, ConnectionModel } from "@newharness/protocol";
import { useState } from "react";
import { Catalogue, FitBadge } from "../settings/downloads.tsx";
import { ConnectionDialog } from "../settings/connection-dialog.tsx";
import { attempt, call } from "../state/calls.ts";
import { models, putConnection, setMainModel, shortModelName } from "../state/models.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ActionButton, Notice } from "../ui/parts.tsx";
import { ScreenHead } from "./conversation-screen.tsx";

const words = strings.addModel;
type Way = "address" | "download" | "file";

export function NoModelForMember() {
  return (
    <>
      <ScreenHead title={words.memberTitle} />
      <div className="screen-body"><Notice>{words.member}</Notice></div>
    </>
  );
}

/** First start for the administrator: three ways to get a model, then choosing the one that answers. */
export function AddModel() {
  const connections = useStore(models, (state) => state.connections);
  const [way, setWay] = useState<Way | null>(null);
  const [dialog, setDialog] = useState(false);
  const found = (connections ?? []).filter((connection) => connection.enabled && chatModels(connection).length > 0);
  const bundled = connections?.find((connection) => connection.kind === "bundled") ?? null;
  return (
    <>
      <ScreenHead title={words.title} />
      <div className="screen-body">
        <p className="lead">{found.length > 0 ? words.chooseMain : words.lead}</p>
        {found.map((connection) => <ChooseMain key={connection.id} connection={connection} />)}
        <div className="ways">
          <WayCard title={words.addressTitle} text={words.addressText} action={words.addressAction} open={way === "address"} onOpen={() => { setWay("address"); setDialog(true); }} />
          <WayCard title={words.downloadTitle} text={words.downloadText} action={words.downloadAction} open={way === "download"} onOpen={() => setWay("download")} />
          <WayCard title={words.fileTitle} text={words.fileText} action={words.fileAction} open={way === "file"} onOpen={() => setWay("file")} />
        </div>
        {way === "address" && connections?.filter((each) => each.kind !== "bundled" && chatModels(each).length === 0).map((each) => <NothingFound key={each.id} connection={each} />)}
        {way === "download" && <section aria-label={words.downloadTitle}><p className="help">{strings.models.catalogueHelp}</p><Catalogue onlyMain /></section>}
        {way === "file" && (bundled ? <LookForFiles connection={bundled} /> : <Notice tone="warn">{words.noBundled}</Notice>)}
      </div>
      {dialog && <ConnectionDialog connection={null} onClose={() => setDialog(false)} />}
    </>
  );
}

const chatModels = (connection: Connection): ConnectionModel[] => connection.models.filter((model) => model.purpose === "chat");

function WayCard({ title, text, action, open, onOpen }: { title: string; text: string; action: string; open: boolean; onOpen: () => void }) {
  return (
    <section className={open ? "way way-open" : "way"}>
      <h2>{title}</h2>
      <p>{text}</p>
      <Button needsServer aria-expanded={open} onClick={onOpen}>{action}</Button>
    </section>
  );
}

function ChooseMain({ connection }: { connection: Connection }) {
  return (
    <section className="choose" aria-label={connection.name}>
      <h2>{connection.name}<small>{strings.chat.runsOn(connection.machine)}</small></h2>
      <ul className="rows">
        {chatModels(connection).map((model) => (
          <li key={model.id} className="row-card">
            <div className="row-main"><p className="download-name">{shortModelName(model.id)} {model.fit && <FitBadge fit={model.fit} />}</p>{model.detail && <p className="help">{model.detail}</p>}</div>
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

function LookForFiles({ connection }: { connection: Connection }) {
  const [looked, setLooked] = useState(false);
  const count = chatModels(connection).length;
  return (
    <Notice action={<ActionButton small busyLabel={words.looking} action={() => lookAgain(connection).then(() => setLooked(true))}>{looked ? words.lookAgain : words.fileAction}</ActionButton>}>
      <span role="status">{looked ? (count > 0 ? words.found(count) : words.noFiles) : words.fileText}</span>
    </Notice>
  );
}
