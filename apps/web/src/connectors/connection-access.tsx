import { type ReactNode, useState } from "react";
import { Fact, Names } from "../skills/facts.tsx";
import { attempt, call } from "../state/calls.ts";
import { putConnector } from "../state/connectors.ts";
import { strings } from "../strings.ts";
import { formatDay, formatFull } from "../ui/format.ts";
import { ActionButton, Notice } from "../ui/parts.tsx";
import { type AddedConnector, whereItRuns } from "./form.ts";

const words = strings.services.page;

/** What it was given access to, and how to end that. `children` are further actions. */
export function ConnectionAccess({ connector, maySignOut, children }: { connector: AddedConnector; maySignOut: boolean; children: ReactNode }) {
  const { id, name, transport, hosts, protocol, signedIn, signedInAt, grantedScopes = [], serviceName, manageUrl } = connector;
  const [unconfirmed, setUnconfirmed] = useState(false);
  const signOut = async (): Promise<void> => {
    setUnconfirmed(false);
    const out = await attempt(() => call("connectors.signOut", { id }));
    if (!out) return;
    const { endedAtService, ...changed } = out;
    putConnector(changed);
    setUnconfirmed(endedAtService === false);
  };
  const since = signedInAt === undefined ? strings.connectors.signedIn : words.since(formatDay(signedInAt));
  return (
    <section aria-label={words.access} className="access">
      <h2 className="group-title">{words.access}</h2>
      <dl className="facts-list">
        {signedIn && <Fact name={strings.connectors.signIn}><span title={signedInAt && formatFull(signedInAt)}>{grantedScopes.length ? words.permissions(since, grantedScopes.join(", ")) : since}</span></Fact>}
        <Fact name={transport.type === "program" ? strings.connectors.runs : strings.connectors.contacts}><code className="full-address">{whereItRuns(transport)}</code></Fact>
        {hosts.length > 0 && <Fact name={strings.connectors.mayReach}><Names list={hosts} /></Fact>}
        {protocol && <Fact name={strings.connectors.protocolName}>{protocol}</Fact>}
      </dl>
      {manageUrl && <p><a href={manageUrl} target="_blank" rel="noopener noreferrer">{words.manage(serviceName ?? name)}</a></p>}
      {unconfirmed && !signedIn && <div role="alert"><Notice tone="warn">{words.notConfirmed(serviceName ?? name, manageUrl !== undefined)}{manageUrl && <> <a className="full-address" href={manageUrl} target="_blank" rel="noopener noreferrer">{manageUrl}</a></>}</Notice></div>}
      <div className="row-actions">
        {signedIn && maySignOut && <ActionButton small action={signOut}>{strings.connectors.signOut}</ActionButton>}
        {children}
      </div>
    </section>
  );
}
