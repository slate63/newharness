import type { PluginPart } from "@newharness/protocol";
import { type ReactNode, useState } from "react";
import { attempt } from "../state/calls.ts";
import { type PartText, readPart } from "../state/plugins.ts";
import { type Route, routeAddress } from "../state/route.ts";
import { strings } from "../strings.ts";
import { ActionButton, Badge } from "../ui/parts.tsx";

const words = strings.plugins;
type Of = { stagingId: string } | { id: string };

/** Where a part is looked at, switched and agreed to once it is installed. */
function placeOf({ type, itemId }: PluginPart): Route | null {
  if (itemId === null) return null;
  switch (type) {
    case "skill": case "command": return { screen: "skills", id: itemId };
    case "helper": return { screen: "settings", section: "helpers" };
    case "hook": return { screen: "settings", section: "hooks" };
    case "mcp-server": return { screen: "connectors", id: itemId };
    case "other": return null;
  }
}

/** Every part, with what can act by itself first. `change` says how each differs from the installed version. */
export function PluginParts({ parts, of, heading: Heading, change = false }: { parts: readonly PluginPart[]; of: Of; heading: "h3" | "h4"; change?: boolean }) {
  const there = parts.filter((part) => part.change !== "removed");
  const usable = there.filter(({ type, state }) => type !== "other" && state !== "unusable");
  const groups: [string, PluginPart[]][] = [
    [words.first, usable.filter(({ actsAlone }) => actsAlone)], [words.then, usable.filter(({ actsAlone }) => !actsAlone)],
    [words.unused, there.filter((part) => !usable.includes(part))], [words.removed, parts.filter((part) => part.change === "removed")],
  ];
  return (
    <div className="plugin-parts">
      {!usable.length && <p className="empty">{words.nothing}</p>}
      {groups.map(([title, group]) => group.length > 0 && (
        <section key={title} aria-label={title}>
          <Heading>{title}</Heading>
          <ul className="rows">{group.map((part) => <PartRow key={part.id} part={part} of={of} change={change} />)}</ul>
        </section>
      ))}
    </div>
  );
}

function PartRow({ part, of, change }: { part: PluginPart; of: Of; change: boolean }) {
  const { id, type, name, about, state, why, itemId } = part;
  const [text, setText] = useState<PartText | null>(null);
  const installed = "id" in of, place = installed ? placeOf(part) : null;
  const said = part.change === "removed" ? "" : (installed ? words.is : words.willBe)[state];
  const next = state === "needs-agreement" ? words.agreeTo : state === "needs-values" ? words.giveValues : words.open;
  return (
    <li className="plugin-part">
      <div className="row-main">
        <p className="part-name"><span className="part-type">{words.types[type]}</span> <strong>{name}</strong></p>
        {about && <p className="help">{about}</p>}
        {why && <p className={type === "other" ? "help" : "problem"}>{why}</p>}
        {((said && state !== "unusable") || (change && part.change !== "removed")) && (
          <p className="badges">
            {change && part.change !== "removed" && <Badge tone={part.change === "changed" ? "warn" : part.change === "new" ? "accent" : "plain"}>{words.changes[part.change]}</Badge>}
            {said && state !== "unusable" && <Badge tone={state === "ready" ? "ok" : "warn"}>{said}</Badge>}
          </p>
        )}
      </div>
      <div className="row-actions">
        {place && itemId && <a className="button button-small" href={routeAddress(place)} aria-label={`${next}: ${name}`}>{next}</a>}
        <ActionButton small look="quiet" aria-expanded={text !== null} aria-label={words.showPart(name)} action={() => (text ? Promise.resolve(setText(null)) : attempt(async () => setText(await readPart(of, id))))}>{text ? strings.close : words.show}</ActionButton>
      </div>
      {text && <PartTexts text={text} isGone={part.change === "removed"} />}
    </li>
  );
}

function PartTexts({ text: { text, before }, isGone }: { text: PartText; isGone: boolean }) {
  const one = (content: string): ReactNode => (content ? <pre className="subject" tabIndex={0}><code>{content}</code></pre> : <p className="help">{words.noText}</p>);
  if (before === null) return <div className="part-text">{one(text)}</div>;
  return (
    <div className="part-text part-texts">
      <section aria-label={words.nowText}><p className="help">{words.nowText}</p>{one(before)}</section>
      {!isGone && <section aria-label={words.newText}><p className="help">{words.newText}</p>{one(text)}</section>}
    </div>
  );
}
