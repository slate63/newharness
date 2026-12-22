import type { Workspace } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { Part } from "../settings/part.tsx";
import { call, explain } from "../state/calls.ts";
import { changeWorkspace } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { ActionButton, Loading, Notice } from "../ui/parts.tsx";

const words = strings.workspaces;

/** Which hosts commands in this workspace may reach. Allowing one needs the password. */
export function HostChoices({ workspace }: { workspace: Workspace }) {
  const [state, setState] = useState<{ choices: string[] | null; problem: string | null }>({ choices: null, problem: null });
  const [chosen, setChosen] = useState<string[]>(workspace.hosts);
  useEffect(() => {
    let wanted = true;
    call("workspaces.hostChoices", {}).then((choices) => wanted && setState({ choices, problem: null }), (error: unknown) => wanted && setState({ choices: null, problem: explain(error) }));
    return () => {
      wanted = false;
    };
  }, []);
  // A host that is allowed here stays visible even when the administrator has taken it off the list.
  const all = [...new Set([...(state.choices ?? []), ...workspace.hosts])].sort();
  const changed = chosen.toSorted().join("\n") !== workspace.hosts.toSorted().join("\n");
  return (
    <Part title={words.hosts} help={words.hostsHelp}>
      {state.problem && <Notice tone="error">{state.problem}</Notice>}
      {!state.choices && !state.problem && <Loading />}
      {state.choices && all.length === 0 && <p className="empty">{words.noHosts}</p>}
      {all.length > 0 && (
        <>
          <ul className="host-list">
            {all.map((host) => <li key={host}><label className="radio"><input type="checkbox" checked={chosen.includes(host)} onChange={(event) => setChosen(event.target.checked ? [...chosen, host] : chosen.filter((each) => each !== host))} /><code>{host}</code></label></li>)}
          </ul>
          <ActionButton look="primary" blocked={changed ? null : strings.saved} action={() => changeWorkspace(call("workspaces.update", { id: workspace.id, hosts: chosen }))}>{words.saveHosts}</ActionButton>
        </>
      )}
    </Part>
  );
}
