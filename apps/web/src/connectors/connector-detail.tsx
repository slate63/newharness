import { type Connector, serverNames, type ToolSetting } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { change, connectors, loadConnectors } from "../state/connectors.ts";
import { go } from "../state/route.ts";
import { useIsAdministrator } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog, Dialog } from "../ui/dialog.tsx";
import { Switch } from "../ui/field.tsx";
import { Icon } from "../ui/icons.tsx";
import { formatAgo, formatFull } from "../ui/format.ts";
import { ActionButton, Notice } from "../ui/parts.tsx";
import { ConnectionAccess } from "./connection-access.tsx";
import { ConnectionHistory } from "./connection-history.tsx";
import { EnableSwitch, NextStep, ConnectorMark, WorkspaceLink } from "./connectors-screen.tsx";
import { DefinitionForm } from "./definition-form.tsx";
import { accountPassword, type AddedConnector, argumentHint, calendarLink, isEditable, promptCommand, valueNames } from "./form.ts";
import { RunsOn } from "./runs-on.tsx";
import { SignInDialog } from "./sign-in-dialog.tsx";
import { ValuesDialog } from "./step-dialogs.tsx";

const words = strings.connectors;
const page = strings.services.page;
const settings: ToolSetting[] = ["ask", "allow", "block"];
const manyTools = 8;

export function ConnectorDetail({ connector }: { connector: AddedConnector }) {
  const [dialog, setDialog] = useState<"edit" | "values" | "delete" | "sign-in" | null>(null);
  const administrator = useIsAdministrator();
  const { id, name, scope, transport, enabled, sharedCredential, alwaysLoad, pictures, prompts, log, problem, state, wantsScope, workspaceId, plugin, lastUsedAt } = connector;
  const list = useStore(connectors, (each) => each.list);
  // In its workspace it can go by another name, so that one of the person's own keeps its name.
  const promptsAs = (workspaceId && serverNames(list ?? [], workspaceId).get(id)) || name;
  const mayEdit = scope === "personal" || administrator;
  const values = valueNames(connector);
  const again = !values.includes(calendarLink) ? words.passwordAgain : values.includes(accountPassword) ? words.bothAgain : words.linkAgain;
  const mayGiveValues = values.length > 0 && (mayEdit || !sharedCredential);
  // Where it could not even connect, the step above leads to the same sign-in.
  const mayAllow = Boolean(wantsScope) && state === "ready" && (mayEdit || !sharedCredential);
  const close = (): void => setDialog(null);
  // A call changes nothing that is pushed, so the list can be older than the last one.
  useEffect(() => { void attempt(loadConnectors); }, [id]);
  const remove = async (): Promise<void> => {
    const gone = await attempt(async () => { await call("connectors.delete", { id }); return true; });
    close();
    if (!gone) return;
    go({ screen: "connectors", id: null });
    await attempt(loadConnectors);
  };
  return (
    <>
      <div className="connector-top">
        <EnableSwitch connector={connector} {...(transport.type === "account" && { label: words.accountEnabled })} />
        <span className="connector-state"><ConnectorMark state={connector.state} />{lastUsedAt && <span className="help" title={formatFull(lastUsedAt)}>{page.lastUsed(formatAgo(lastUsedAt))}</span>}</span>
        <NextStep connector={connector} />
        <WorkspaceLink connector={connector} />
      </div>
      {problem && <Notice tone="error">{problem}</Notice>}
      {wantsScope !== undefined && <Notice tone="warn" action={mayAllow && <Button small look="primary" needsServer onClick={() => setDialog("sign-in")}>{words.allowScope}</Button>}>{wantsScope ? words.wantsScope(wantsScope.split(" ").join(", ")) : words.wantsUnnamed}</Notice>}
      {sharedCredential && <Notice>{words.credentialNote}</Notice>}
      <div className="row-actions">
        {enabled && <ActionButton small action={() => change(call("connectors.restart", { id }))}>{words.restart}</ActionButton>}
        {mayGiveValues && <Button small needsServer onClick={() => setDialog("values")}>{transport.type === "account" ? again : words.steps.values}</Button>}
        {mayEdit && !workspaceId && !plugin && isEditable(connector) && <Button small needsServer onClick={() => setDialog("edit")}>{words.edit}</Button>}
      </div>
      <RunsOn connector={connector} />
      <Tools connector={connector} />
      {!workspaceId && <Switch label={words.alwaysLoad} help={words.alwaysLoadHelp} checked={alwaysLoad} onChange={(on) => change(call("connectors.setAlwaysLoad", { id, alwaysLoad: on }))} />}
      {pictures !== undefined && <Switch label={strings.services.pictures} help={strings.services.picturesHelp} checked={pictures} onChange={(on) => change(call("connectors.setPictures", { id, pictures: on }))} />}
      {prompts.length > 0 && (
        <section aria-label={words.prompts}>
          <h2 className="group-title">{words.prompts}</h2>
          <p className="help">{words.promptsHelp}</p>
          <ul className="rows">{prompts.map((prompt) => <li key={prompt.name} className="row-card"><div className="row-main"><p className="download-name"><code>/{promptCommand(promptsAs, prompt.name)} {argumentHint(prompt.arguments)}</code></p>{prompt.description && <p className="help">{prompt.description}</p>}</div></li>)}</ul>
        </section>
      )}
      <ConnectionHistory connector={connector} />
      <ConnectionAccess connector={connector} maySignOut={mayEdit || !sharedCredential}>{mayEdit && !plugin && <Button small needsServer onClick={() => setDialog("delete")}>{words.delete}</Button>}</ConnectionAccess>
      <details className="file"><summary>{words.log}</summary>{log.length > 0 ? <pre className="subject" tabIndex={0}><code>{log.join("\n")}</code></pre> : <p className="empty">{words.noLog}</p>}</details>
      {dialog === "values" && <ValuesDialog connector={connector} onClose={close} />}
      {dialog === "sign-in" && <SignInDialog connector={connector} onClose={close} />}
      {dialog === "edit" && isEditable(connector) && <Dialog wide title={words.editTitle(name)} onClose={close}><DefinitionForm type={connector.transport.type} connector={connector} onClose={close} onSaved={close} /></Dialog>}
      {dialog === "delete" && <ConfirmDialog danger title={words.deleteTitle(name)} text={scope === "shared" ? words.deleteShared : words.deleteOwn} action={words.delete} onClose={close} onConfirm={() => void remove()} />}
    </>
  );
}

function Tools({ connector }: { connector: Connector }) {
  const [query, setQuery] = useState("");
  const { id, tools } = connector;
  const wanted = query.trim().toLowerCase();
  const found = wanted ? tools.filter((tool) => `${tool.name} ${tool.description}`.toLowerCase().includes(wanted)) : tools;
  return (
    <section aria-label={words.tools}>
      <h2 className="group-title">{words.tools}</h2>
      {tools.length === 0 ? <p className="empty">{words.noTools}</p> : <p className="help">{words.toolsHelp}</p>}
      {tools.length > manyTools && <div className="search tool-search"><Icon name="search" size={16} /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label={words.searchTools} placeholder={words.searchTools} /></div>}
      {wanted && <p className={found.length === 0 ? "empty" : "visually-hidden"} role="status">{found.length === 0 ? words.noToolHits : strings.menu.hits(found.length)}</p>}
      {[{ title: page.looks, list: found.filter((tool) => tool.looks) }, { title: page.changes, list: found.filter((tool) => !tool.looks) }].map(({ title, list }) => list.length > 0 && (
        <div key={title} className="tool-group"><h3>{title}</h3><ul className="rows" aria-label={title}>{list.map((tool) => <ToolRow key={tool.name} connectorId={id} tool={tool} />)}</ul></div>
      ))}
    </section>
  );
}

function ToolRow({ connectorId, tool }: { connectorId: string; tool: Connector["tools"][number] }) {
  // Shown at once and taken back if the password is not given.
  const [pending, setPending] = useState<ToolSetting | null>(null);
  const set = (setting: ToolSetting): void => {
    setPending(setting);
    void change(call("connectors.setTool", { id: connectorId, tool: tool.name, setting, ...(setting === "allow" && tool.hash !== undefined && { hash: tool.hash }) })).finally(() => setPending(null));
  };
  return (
    <li className="row-card tool-row">
      <div className="row-main"><p className="download-name"><code>{tool.name}</code></p>{tool.description && <p className="help skill-text">{tool.description}</p>}{tool.changed && <p className="tool-changed">{page.changed}</p>}{tool.asks === "always" && <p className="help">{page.alwaysAsks}</p>}</div>
      {tool.forModel === false ? <p className="help">{words.onlyForPages}</p> : (
        <div className="segments" role="radiogroup" aria-label={words.toolSetting(tool.name)}>
          {settings.filter((each) => each !== "allow" || tool.asks !== "always").map((each) => (
            <label key={each} className="segment"><input type="radio" name={`${connectorId}-${tool.name}`} checked={(pending ?? tool.setting) === each} disabled={pending !== null} onChange={() => set(each)} /><span>{words.settings[each]}</span></label>
          ))}
        </div>
      )}
    </li>
  );
}
