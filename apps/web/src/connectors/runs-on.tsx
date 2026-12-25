import type { Connector } from "@newharness/protocol";
import { useEffect } from "react";
import { attempt, call } from "../state/calls.ts";
import { loadConnectors } from "../state/connectors.ts";
import { computers, loadComputers } from "../state/devices.ts";
import { useIsAdministrator } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Icon } from "../ui/icons.tsx";
import { MenuItem, Popover } from "../ui/popover.tsx";

const words = strings.commands.runsOn;

/** Where an MCP server that is a program runs for this person. Not there while there is nothing to choose. */
export function RunsOn({ connector: { id, runsOn, sharedCredential, workspaceId, plugin } }: { connector: Connector }) {
  const administrator = useIsAdministrator();
  const mayMove = runsOn !== undefined && !workspaceId && !plugin && (administrator || !sharedCredential);
  const list = (useStore(computers) ?? []).filter((each) => each.abilities.includes("programs"));
  useEffect(() => { if (mayMove) void attempt(loadComputers, () => undefined); }, [mayMove]);
  if (!mayMove || (list.length === 0 && runsOn === "server")) return null;
  const now = list.find((each) => each.id === runsOn);
  const name = runsOn === "server" ? words.server : (now?.name ?? words.gone);
  return (
    <section aria-label={words.title}>
      <h2 className="group-title">{words.title}</h2>
      <Popover menu label={words.title} button={{ look: "quiet", small: true, className: "picker", "aria-label": `${words.title}: ${name}`, children: <><Icon name="server" size={16} /><span className="picker-text">{name}</span></> }}>
        {(close) => {
          const choose = (device: string | null) => (): void => { close(); if ((device ?? "server") !== runsOn) void attempt(async () => { await call("connectors.runOn", { id, device }); await loadConnectors(); }); };
          return (
            <>
              <MenuItem checked={runsOn === "server"} onSelect={choose(null)}>{words.server}</MenuItem>
              {list.map((each) => <MenuItem key={each.id} checked={each.id === runsOn} onSelect={choose(each.id)}>{each.name}{!each.online && <small>{words.away}</small>}</MenuItem>)}
            </>
          );
        }}
      </Popover>
      <p className="help">{runsOn === "server" ? words.help : words.whoReads}</p>
    </section>
  );
}
