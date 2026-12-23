import { useContext, useId, useState } from "react";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { type GivenLink, toolGave } from "./describe-call.ts";
import { LinkRules } from "./link-dialog.tsx";
import "../styles/services.css";

const words = strings.services.gave;
/** More than this fold away. */
const mostLinks = 6;

/** What a tool of an MCP server gave beside its words: links, and what it meant for the person alone. Its texts are shown as they are, without any form. */
export function ToolGave({ connector, detail }: { connector: string; detail: unknown }) {
  const { links, forUser } = toolGave(detail);
  const [all, setAll] = useState(false);
  const label = useId();
  if (!links.length && !forUser) return null;
  const shown = all ? links : links.slice(0, mostLinks);
  return (
    <div className="tool-gave">
      {forUser && (
        <div>
          <p className="tool-label" id={label}>{words.onlyYou(connector)}</p>
          <pre tabIndex={0} role="region" aria-labelledby={label}>{forUser}</pre>
          <p className="help">{words.notGiven}</p>
        </div>
      )}
      {links.length > 0 && (
        <div>
          <p className="tool-label">{words.links(connector)}</p>
          <ul aria-label={words.links(connector)}>{shown.map((link) => <li key={link.key}><bdi>{link.title}</bdi><Address link={link} /></li>)}</ul>
          {links.length > shown.length && <Button look="quiet" small icon="chevronDown" onClick={() => setAll(true)}>{words.moreLinks(links.length - shown.length)}</Button>}
        </div>
      )}
    </div>
  );
}

/** The address itself is what opens, never the title, which the server chose. */
function Address({ link: { address, opens } }: { link: GivenLink }) {
  const rules = useContext(LinkRules);
  if (!opens) return <bdi className="tool-address">{address}</bdi>;
  if (rules && !rules.known(address)) return <button type="button" className="link-button tool-address" onClick={() => rules.ask(address)}>{address}</button>;
  return <a className="tool-address" href={address} target="_blank" rel="noopener noreferrer">{address}</a>;
}
