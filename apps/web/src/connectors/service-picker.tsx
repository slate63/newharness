import type { Service } from "@newharness/protocol";
import { useCallback, useEffect, useState } from "react";
import { call, explain } from "../state/calls.ts";
import { strings } from "../strings.ts";
import "../styles/services.css";
import { Button } from "../ui/button.tsx";
import { Icon } from "../ui/icons.tsx";
import { ActionButton, Badge, Loading, Notice } from "../ui/parts.tsx";
import { groupsOf, matches } from "./service.ts";

const words = strings.services;

/** The services that are ready to be added. Showing them contacts nobody. */
export function ServicePicker({ onPick, onAddress }: { onPick: (service: Service) => void; onAddress?: () => void }) {
  const [list, setList] = useState<Service[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const load = useCallback((): Promise<void> => call("connectors.services", {}).then((found) => { setProblem(null); setList(found); }, (error: unknown) => setProblem(explain(error))), []);
  useEffect(() => void load(), [load]);

  if (problem !== null) return <div role="alert"><Notice tone="error" action={<ActionButton small action={load}>{strings.retry}</ActionButton>}>{problem}</Notice></div>;
  if (!list) return <Loading />;
  if (list.length === 0) {
    return (
      <div className="no-services">
        <p><strong>{words.none}</strong></p>
        <p className="help">{words.noneHelp}</p>
        {onAddress && <div><Button look="primary" onClick={onAddress}>{words.enterAddress}</Button></div>}
      </div>
    );
  }
  const found = list.filter((each) => matches(each, query.trim()));
  // What blocks all of them, such as the offline switch, is said once.
  const forAll = list.length > 1 && list.every((each) => each.blocked === list[0]?.blocked) ? list[0]?.blocked : "";
  return (
    <>
      <div className="search"><Icon name="search" size={16} /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label={words.search} placeholder={words.search} /></div>
      {forAll && <Notice tone="warn">{forAll}</Notice>}
      {query.trim() !== "" && <p className={found.length === 0 ? "empty" : "visually-hidden"} role="status">{found.length === 0 ? words.noHits : strings.menu.hits(found.length)}</p>}
      {groupsOf(found).map((group) => (
        <section key={group.category} aria-label={words.categories[group.category]}>
          <h3 className="group-title">{words.categories[group.category]}</h3>
          <ul className="services">{group.list.map((service) => <li key={service.id}><ServiceRow service={service} blocked={forAll ? "" : service.blocked} onPick={onPick} /></li>)}</ul>
        </section>
      ))}
    </>
  );
}

function ServiceRow({ service, blocked, onPick }: { service: Service; blocked: string; onPick: (service: Service) => void }) {
  const { id, name, summary, ways, checked } = service;
  const way = ways[0]?.way;
  return (
    <button type="button" className="service-row" data-service={id} onClick={() => onPick(service)}>
      <span className="service-name"><strong>{name}</strong>{checked === "" && <Badge>{words.untried}</Badge>}<small>{summary}</small></span>
      <span className="service-needs">{way && words.needs[way]}</span>
      {blocked && <span className="service-blocked"><Icon name="lock" size={16} />{blocked}</span>}
    </button>
  );
}
