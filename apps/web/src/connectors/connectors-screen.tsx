import type { Connector } from "@newharness/protocol";
import { useState } from "react";
import { ScreenHead } from "../conversation/conversation-screen.tsx";
import { call } from "../state/calls.ts";
import { change, connectors } from "../state/connectors.ts";
import { routeAddress } from "../state/route.ts";
import { serverInfo, useIsAdministrator } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Switch } from "../ui/field.tsx";
import { Icon } from "../ui/icons.tsx";
import { ActionButton, Loading } from "../ui/parts.tsx";
import { StateMark } from "../ui/state-mark.tsx";
import { AddConnectorDialog } from "./add-dialog.tsx";
import { ConnectorDetail } from "./connector-detail.tsx";
import { nextStep, whereItRuns, type Step } from "./form.ts";
import { useScopes } from "./scope.tsx";
import { StepDialog } from "./step-dialogs.tsx";

const words = strings.connectors;

export function ConnectorsScreen({ id }: { id: string | null }) {
  const list = useStore(connectors, (state) => state.list);
  const connector = list?.find((each) => each.id === id);
  return (
    <>
      <ScreenHead title={connector?.name ?? words.title}>{id !== null && <a className="button button-quiet button-small" href={routeAddress({ screen: "connectors", id: null })}><Icon name="chevronLeft" size={16} />{words.back}</a>}</ScreenHead>
      <div className="screen-body">
        {!list ? <Loading /> : id === null ? <ConnectorList list={list} /> : connector ? <ConnectorDetail key={connector.id} connector={connector} /> : <p>{words.gone}</p>}
      </div>
    </>
  );
}

function ConnectorList({ list }: { list: Connector[] }) {
  const [adding, setAdding] = useState(false);
  const mayAdd = useScopes().length > 0;
  const sandbox = useStore(serverInfo, (state) => state.info?.sandbox);
  return (
    <>
      <p>{words.lead}</p>
      {sandbox && !sandbox.available && <p className="help">{words.noSandbox(sandbox.reason)}</p>}
      {mayAdd && <p><Button look="primary" icon="plus" needsServer onClick={() => setAdding(true)}>{words.add}</Button></p>}
      {list.length === 0 && <p className="empty">{mayAdd ? words.none : words.noneMember}</p>}
      {(["shared", "personal"] as const).map((scope) => {
        const group = list.filter((each) => each.scope === scope);
        return group.length > 0 && (
          <section key={scope} aria-label={words.groups[scope]}>
            <h2 className="group-title">{words.groups[scope]}</h2>
            <ul className="rows">{group.map((connector) => <ConnectorRow key={connector.id} connector={connector} />)}</ul>
          </section>
        );
      })}
      {adding && <AddConnectorDialog onClose={() => setAdding(false)} />}
    </>
  );
}

function ConnectorRow({ connector }: { connector: Connector }) {
  const { id, name, transport, tools, problem, sharedCredential } = connector;
  return (
    <li className="row-card">
      <div className="row-main">
        <h3><a href={routeAddress({ screen: "connectors", id })}>{name}</a></h3>
        <p className="facts"><span>{words[transport.type]}</span><span className="mono one-line">{whereItRuns(transport)}</span>{tools.length > 0 && <span>{words.toolCount(tools.length)}</span>}{sharedCredential && <span>{words.sharedCredential}</span>}</p>
        <p className="connector-state"><ConnectorMark state={connector.state} />{problem && <span className="problem">{problem}</span>}</p>
      </div>
      <div className="row-actions"><NextStep connector={connector} /><EnableSwitch connector={connector} hideLabel /></div>
    </li>
  );
}

/** The state in words, with a shape of its own so that colour is never the only sign. */
export function ConnectorMark({ state }: { state: Connector["state"] }) {
  const shape = state === "ready" ? "ready" : state === "failed" ? "failed" : state === "off" ? "off" : state === "installing" || state === "starting" ? "busy" : "waiting";
  return <span role="status"><StateMark shape={shape} label={words.states[state]} /></span>;
}

export function EnableSwitch({ connector, hideLabel = false }: { connector: Connector; hideLabel?: boolean }) {
  const { id, name, enabled } = connector;
  return <Switch hideLabel={hideLabel} label={hideLabel ? words.enable(name) : words.enabled} checked={enabled} onChange={(on) => change(call("connectors.enable", { id, enabled: on }))} />;
}

/** The one button that moves a connector on. A member cannot supply what only the administrator may. */
export function NextStep({ connector }: { connector: Connector }) {
  const [open, setOpen] = useState<Step | null>(null);
  const administrator = useIsAdministrator();
  const { id } = connector;
  const step = nextStep(connector);
  // The switch beside it already says how to turn a connector on.
  if (step === "enable" || (step === null && open === null)) return null;
  const notMine = connector.sharedCredential && !administrator && (step === "values" || step === "sign-in");
  if (notMine) return null;
  return (
    <>
      {step === "restart" && <ActionButton small icon="retry" action={() => change(call("connectors.restart", { id }))}>{words.steps.restart}</ActionButton>}
      {step !== null && step !== "restart" && <Button small look="primary" needsServer onClick={() => setOpen(step)}>{words.steps[step]}</Button>}
      {open && <StepDialog step={open} connector={connector} onClose={() => setOpen(null)} />}
    </>
  );
}
