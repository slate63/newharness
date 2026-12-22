import type { Connector } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { loadConnectors } from "../state/connectors.ts";
import { routeAddress } from "../state/route.ts";
import { useIsAdministrator } from "../state/server-info.ts";
import { strings } from "../strings.ts";
import { Switch } from "../ui/field.tsx";
import { ConnectorMark, EnableSwitch, NextStep } from "./connectors-screen.tsx";

const words = strings.builtIn;

/** This app's own MCP server in the list. It is always there. */
export function BuiltInRow({ connector }: { connector: Connector }) {
  const { id, name, state, problem } = connector;
  return (
    <section aria-label={words.group}>
      <h2 className="group-title">{words.group}</h2>
      <ul className="rows">
        <li className="row-card">
          <div className="row-main">
            <h3><a href={routeAddress({ screen: "connectors", id })}>{name}</a></h3>
            <p className="facts"><span>{words.what}</span></p>
            {state !== "ready" && <p className="connector-state"><ConnectorMark state={state} />{problem && <span className="help">{problem}</span>}</p>}
          </div>
          <div className="row-actions">{state === "failed" && <NextStep connector={connector} />}<EnableSwitch connector={connector} hideLabel /></div>
        </li>
      </ul>
    </section>
  );
}

export function BuiltInDetail({ connector }: { connector: Connector }) {
  const { state, problem, tools } = connector;
  const administrator = useIsAdministrator();
  const groups = [{ title: words.looks, help: words.looksHelp, tools: tools.filter((tool) => tool.setting === "allow") }, { title: words.changes, help: words.changesHelp, tools: tools.filter((tool) => tool.setting !== "allow") }];
  return (
    <>
      <p>{words.lead}</p>
      <p className="help">{words.never}</p>
      <div className="connector-top">
        <EnableSwitch connector={connector} label={words.use} />
        <span className="connector-state"><ConnectorMark state={state} />{problem && <span className="help">{problem}</span>}</span>
        {state === "failed" && <NextStep connector={connector} />}
      </div>
      {administrator && <ForEveryone />}
      {groups.map(({ title, help, tools: some }) => some.length > 0 && (
        <section key={title} className="built-in-tools" aria-label={title}>
          <h2 className="group-title">{title}</h2>
          <p className="help">{help}</p>
          <ul className="rows">{some.map((tool) => <li key={tool.name} className="row-card"><div className="row-main"><p className="download-name"><code>{tool.name}</code></p><p className="help">{tool.description}</p></div></li>)}</ul>
        </section>
      ))}
    </>
  );
}

/** The administrator's switch for the whole server. */
function ForEveryone() {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => { void attempt(async () => setOn((await call("server.settings", {})).builtInMcp)); }, []);
  if (on === null) return null;
  const set = (builtInMcp: boolean) => attempt(async () => { setOn((await call("server.updateSettings", { builtInMcp })).builtInMcp); await loadConnectors(); });
  return <Switch label={words.everyone} help={words.everyoneHelp} checked={on} onChange={set} />;
}
