import type { Connector } from "@newharness/protocol";
import { useEffect } from "react";
import { attempt, call } from "../state/calls.ts";
import { loadConnectors } from "../state/connectors.ts";
import { computers, loadComputers } from "../state/devices.ts";
import { routeAddress } from "../state/route.ts";
import { serverInfo, useIsAdministrator } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Icon } from "../ui/icons.tsx";
import { Notice } from "../ui/parts.tsx";
import { MenuItem, Popover } from "../ui/popover.tsx";

const words = strings.commands.runsOn;
const lead = strings.services;
const onServer = "server";

/** Chooses where a program runs for this person. A problem becomes a message. */
export const runOn = (id: string, device: string | null): Promise<unknown> => attempt(async () => { await call("connectors.runOn", { id, device }); await loadConnectors(); });

/** Where an MCP server that is a program runs for this person. Not there for one that runs on the server only, or while there is nothing to choose. */
export function RunsOn({ connector: { id, runsOn, sharedCredential, workspaceId, plugin } }: { connector: Connector }) {
  const administrator = useIsAdministrator();
  if (runsOn === undefined || workspaceId || plugin || (sharedCredential && !administrator)) return null;
  return <Place runsOn={runsOn} onChoose={(device) => { if ((device ?? onServer) !== runsOn) void runOn(id, device); }} />;
}

/** The same for one that is not saved yet, on a server that cannot run it. `replaced`: what does its work without a program stands above. */
export function RunsOnNew({ device, onChoose, replaced }: { device: string | null; onChoose: (device: string | null) => void; replaced: boolean }) {
  return <Place isNew runsOn={device ?? onServer} onChoose={onChoose} replaced={replaced} />;
}

function Place({ runsOn, onChoose, isNew = false, replaced = false }: { runsOn: string; onChoose: (device: string | null) => void; isNew?: boolean; replaced?: boolean }) {
  const noPrograms = useStore(serverInfo, ({ info }) => info?.sandbox.available === false);
  const mayAdd = useStore(serverInfo, ({ info }) => info?.mayAddComputers ?? false);
  const known = useStore(computers);
  const list = (known ?? []).filter((each) => each.abilities.includes("programs"));
  useEffect(() => { void attempt(loadComputers, () => undefined); }, []);
  const isHere = runsOn === onServer;
  // Where it cannot run, the page leads to a computer.
  const leads = noPrograms && isHere;
  if (isNew ? !noPrograms : isHere && !leads && list.length === 0) return null;
  const none = known !== null && list.length === 0;
  const name = isHere ? words.server : (list.find((each) => each.id === runsOn)?.name ?? words.gone);
  const picker = leads ? { children: lead.chooseComputer } : { className: "picker", "aria-label": `${words.title}: ${name}`, children: <><Icon name="server" size={16} /><span className="picker-text">{name}</span><Icon name="chevronDown" size={12} /></> };
  // The menu keeps its place among these, so that the focus is still on its button once something was chosen.
  return (
    <section className="runs-on" aria-label={words.title}>
      {isNew ? !leads && <p className="field-label">{words.title}</p> : <h2 className="group-title">{words.title}</h2>}
      {leads && <Notice>{!replaced && <><strong>{lead.noPrograms}</strong> </>}{lead.elsewhere}{none && !mayAdd && ` ${strings.devices.notYours}`}</Notice>}
      {leads && none && mayAdd && <a className="button button-plain button-small" href={routeAddress({ screen: "settings", section: "computers" })}>{lead.setUpComputer}</a>}
      {(list.length > 0 || !isHere) && (
        <Popover menu label={words.title} button={{ small: true, ...picker }}>
          {(close) => {
            const choose = (device: string | null) => (): void => { close(); onChoose(device); };
            return (
              <>
                <MenuItem checked={isHere} onSelect={choose(null)}>{words.server}</MenuItem>
                {list.map((each) => <MenuItem key={each.id} checked={each.id === runsOn} onSelect={choose(each.id)}>{each.name}{!each.online && <small>{words.away}</small>}</MenuItem>)}
              </>
            );
          }}
        </Popover>
      )}
      {!leads && <p className="help">{isHere ? words.help : words.whoReads}</p>}
    </section>
  );
}
