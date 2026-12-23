import type { Result, Workspace, WorkspaceServer } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { ConnectorMark } from "../connectors/connectors-screen.tsx";
import { Part } from "../settings/part.tsx";
import { attempt, call, explain } from "../state/calls.ts";
import { connectors, loadConnectors } from "../state/connectors.ts";
import { routeAddress } from "../state/route.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { ActionButton, Badge, Notice } from "../ui/parts.tsx";
import { AddServerDialog } from "./add-server-dialog.tsx";
import { nameOf, ServerFacts } from "./server-facts.tsx";
import "../styles/workspace-servers.css";

const words = strings.files.servers;

/** The MCP servers that the file of a trusted workspace names. Looking at them starts none and asks nothing of them. */
export function WorkspaceServers({ workspace }: { workspace: Workspace }) {
  const { id } = workspace;
  const list = useStore(connectors, (state) => state.list);
  const [found, setFound] = useState<Result<"workspaces.servers">>({ problem: "", servers: [] });
  const [round, setRound] = useState(0);
  const [adding, setAdding] = useState<WorkspaceServer | null>(null);
  const again = (): void => setRound((before) => before + 1);
  // Nobody says when the file changes, so it is also read when somebody comes back to the page.
  useEffect(() => {
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, []);
  useEffect(() => {
    let wanted = true;
    call("workspaces.servers", { id }).then((next) => wanted && setFound(next), (error: unknown) => wanted && setFound({ problem: explain(error), servers: [] }));
    return () => {
      wanted = false;
    };
  }, [id, workspace, list, round]);
  const { problem, servers } = found;
  const declined = servers.filter(({ state }) => state === "declined");
  const row = (server: WorkspaceServer) => <ServerRow key={server.key} workspaceId={id} server={server} onAdd={() => setAdding(server)} onChanged={again} />;
  if (!problem && servers.length === 0) return null;
  return (
    <Part title={words.title} help={words.lead}>
      {problem && <Notice tone="error">{problem}</Notice>}
      {servers.length > declined.length && <ul className="rows">{servers.filter((server) => !declined.includes(server)).map(row)}</ul>}
      {declined.length > 0 && <details className="file declined-servers"><summary>{words.declined(declined.length)}</summary><ul className="rows">{declined.map(row)}</ul></details>}
      {adding && <AddServerDialog workspaceId={id} server={adding} onClose={() => setAdding(null)} onChanged={again} />}
    </Part>
  );
}

function ServerRow({ workspaceId, server, onAdd, onChanged }: { workspaceId: string; server: WorkspaceServer; onAdd: () => void; onChanged: () => void }) {
  const [removing, setRemoving] = useState(false);
  const { key, hash, state, problem, connectorId } = server;
  const name = nameOf(server);
  const connector = useStore(connectors, ({ list }) => list?.find((each) => each.id === connectorId));
  const decline = (): Promise<unknown> => attempt(() => call("workspaces.declineServer", { id: workspaceId, key, hash })).then(onChanged);
  const remove = async (): Promise<void> => {
    if (!connectorId) return;
    await attempt(async () => { await call("connectors.delete", { id: connectorId }); await loadConnectors(); });
    setRemoving(false);
    onChanged();
  };
  const isOffered = state === "new" || state === "changed" || state === "declined";
  return (
    <li className="row-card workspace-server">
      <div className="row-main">
        <div className="server-name"><h3>{name}</h3>{state === "added" && <Badge tone="ok">{words.states.added}</Badge>}{state === "changed" && <Badge tone="warn">{words.states.changed}</Badge>}</div>
        <ServerFacts server={server} />
        {problem && <p className={state === "changed" ? "problem" : undefined}>{problem}</p>}
        {connector && (
          <p className="connector-state">
            {state === "added" && <><ConnectorMark state={connector.state} />{connector.problem && <span className="problem">{connector.problem}</span>}</>}
            <a href={routeAddress({ screen: "connectors", id: connector.id })}>{words.onScreen}</a>
          </p>
        )}
        {(isOffered || state === "removed") && (
          <div className="row-actions">
            {isOffered && <Button small look="primary" needsServer aria-label={words.addNamed(name)} onClick={onAdd}>{words.add}</Button>}
            {isOffered && state !== "declined" && <ActionButton small aria-label={words.notNowNamed(name)} action={decline}>{words.notNow}</ActionButton>}
            {state === "removed" && <Button small needsServer aria-label={words.removeNamed(name)} onClick={() => setRemoving(true)}>{words.remove}</Button>}
          </div>
        )}
      </div>
      {removing && <ConfirmDialog danger title={strings.connectors.deleteTitle(name)} text={strings.connectors.deleteOwn} action={words.remove} onClose={() => setRemoving(false)} onConfirm={() => void remove()} />}
    </li>
  );
}
