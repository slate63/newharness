import type { Connector, MarketEntry, PickedServer, Service } from "@newharness/protocol";
import { type FormEvent, useEffect, useId, useState } from "react";
import { Fact } from "../skills/facts.tsx";
import { attempt, call } from "../state/calls.ts";
import { loadMarket, market } from "../state/market.ts";
import { go, routeAddress } from "../state/route.ts";
import { useIsAdministrator } from "../state/server-info.ts";
import { link } from "../state/session.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import "../styles/services.css";
import { useAttemptHere } from "../ui/attempt-here.tsx";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { formatPlainDay } from "../ui/format.ts";
import { Icon } from "../ui/icons.tsx";
import { ActionButton, Badge, Loading, Notice } from "../ui/parts.tsx";
import { Drafts } from "./add-dialog.tsx";
import { categories, fits, hostOf, isThere, waysOf } from "./market.ts";
import { useScopes } from "./scope.tsx";
import { needOf } from "./service.ts";
import { ServicePage, ServiceStart } from "./service-page.tsx";
import { Choice, takenNames } from "./service-parts.tsx";
import { freeName } from "./service.ts";

const words = strings.market, services = strings.services;
/** `from` is the registry it was found in, or null for one of the list that ships with the app. */
type Looked = { entry: MarketEntry; from: string | null };

/** MCP servers to find and add. Opening this contacts nobody. Only a search in the registry does. */
export function Discover({ list }: { list: Connector[] }) {
  const found = useStore(market);
  const online = useStore(link, ({ status }) => status === "open");
  const mayAdd = useScopes().length > 0;
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<Service["category"] | null>(null);
  const [looked, setLooked] = useState<Looked | null>(null);
  const [service, setService] = useState<Service | null>(null);
  useEffect(() => { if (online) void attempt(loadMarket); }, [online]);
  if (!found) return <Loading />;
  const isWanted = (each: PickedServer | Service, ...shown: string[]): boolean => (category === null || each.category === category) && fits(query, services.categories[each.category], ...shown);
  const picked = found.picked.filter((each) => isWanted(each, each.title, each.summary, each.repository));
  const offered = found.services.filter((each) => isWanted(each, each.name, each.summary));
  const hits = picked.length + offered.length;
  return (
    <>
      <p>{words.lead}</p>
      {!mayAdd && <p className="help">{words.member}</p>}
      <div className="skill-actions">
        <div className="search"><Icon name="search" size={16} /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label={words.search} placeholder={words.search} /></div>
        <div className="segments" role="group" aria-label={words.categoriesLabel}>
          <Button small aria-pressed={category === null} onClick={() => setCategory(null)}>{words.all}</Button>
          {categories.map((each) => <Button key={each} small aria-pressed={category === each} onClick={() => setCategory(each)}>{services.categories[each]}</Button>)}
        </div>
      </div>
      <p className="visually-hidden" role="status">{query.trim() || category ? strings.menu.hits(hits) : ""}</p>
      {hits === 0 && <p className="empty">{words.noHits}</p>}
      {picked.length > 0 && (
        <section aria-label={words.picked}>
          <h2 className="group-title">{words.picked}</h2>
          <p className="help">{words.pickedHelp}</p>
          <ul className="rows">{picked.map((entry) => <EntryRow key={entry.id} entry={entry} isAdded={isThere(list, entry)} note={entry.checked === "" ? words.untried : ""} onLook={() => setLooked({ entry, from: null })} />)}</ul>
        </section>
      )}
      {offered.length > 0 && (
        <section aria-label={words.services}>
          <h2 className="group-title">{words.services}</h2>
          <p className="help">{words.servicesHelp}</p>
          <ul className="rows">
            {offered.map((each) => (
              <li key={each.id} className="row-card">
                <div className="row-main">
                  <h3>{each.name}</h3>
                  <p className="skill-text">{each.summary}</p>
                  <p className="facts"><span>{needOf(each)}</span>{each.checked === "" && <span>{words.untried}</span>}{each.blocked && <span>{each.blocked}</span>}</p>
                </div>
                <div className="row-actions">{list.some(({ serviceId }) => serviceId === each.id) && <Badge tone="ok">{words.added}</Badge>}<Button small aria-label={words.lookAt(each.name)} onClick={() => setService(each)}>{words.look}</Button></div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <RegistrySearch key={found.registry} address={found.registry} list={list} onLook={(entry, from) => setLooked({ entry, from })} />
      {looked && <EntryDialog {...looked} mayAdd={mayAdd} onClose={() => setLooked(null)} />}
      {service && <ServiceDialog service={service} onClose={() => setService(null)} />}
    </>
  );
}

function EntryRow({ entry, isAdded, note, onLook }: { entry: MarketEntry; isAdded: boolean; note: string; onLook: () => void }) {
  const { title, summary, publisher, licence, version, problem, notes, drafts: [draft] } = entry;
  const place = !draft ? "" : draft.transport.type === "program" ? strings.connectors.program : words.at(hostOf(draft));
  return (
    <li className="row-card">
      <div className="row-main">
        <h3>{title}</h3>
        <p className="skill-text">{summary}</p>
        <p className="facts">{[publisher, place, licence, version, note, problem && words.cannot, ...(problem ? [] : notes.slice(0, note ? 0 : 1))].filter(Boolean).map((fact) => <span key={fact}>{fact}</span>)}</p>
      </div>
      <div className="row-actions">{isAdded && <Badge tone="ok">{words.added}</Badge>}<Button small aria-label={words.lookAt(title)} onClick={onLook}>{words.look}</Button></div>
    </li>
  );
}

type Found = { entries: MarketEntry[]; next: string | null; query: string };
/** The words leave the server only when the person presses the button. */
function RegistrySearch({ address, list, onLook }: { address: string; list: Connector[]; onLook: (entry: MarketEntry, from: string) => void }) {
  const isAdministrator = useIsAdministrator();
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [problem, attemptHere] = useAttemptHere();
  const id = useId();
  if (!address) {
    if (!isAdministrator) return null;
    return <p className="help">{words.noRegistry} <a href={routeAddress({ screen: "settings", section: "server" })}>{words.openSettings}</a></p>;
  }
  const { host } = new URL(address);
  const search = (): Promise<unknown> => attemptHere(async () => { setFound(null); setFound({ ...await call("market.search", { query }), query }); });
  const more = ({ entries, next, query: asked }: Found): Promise<unknown> => attemptHere(async () => {
    const page = await call("market.search", { query: asked, ...(next !== null && { cursor: next }) });
    // The registry can have changed between two pages.
    setFound((now) => (now?.entries === entries ? { query: asked, next: page.next, entries: [...entries, ...page.entries.filter((each) => !entries.some((other) => other.id === each.id))] } : now));
  });
  const blocked = query.trim().length < 2 ? words.tooShort : null;
  return (
    <section aria-label={words.registry}>
      <h2 className="group-title">{words.registry}</h2>
      <p className="help" id={id}>{words.registryHelp(host)}</p>
      <form className="skill-actions" onSubmit={(event: FormEvent) => { event.preventDefault(); if (!blocked) void search(); }}>
        <div className="search"><Icon name="search" size={16} /><input type="search" value={query} maxLength={100} onChange={(event) => setQuery(event.target.value)} aria-label={words.registrySearch} aria-describedby={id} placeholder={words.registrySearch} /></div>
        <ActionButton busyLabel={words.finding} blocked={blocked} action={search}>{words.find}</ActionButton>
      </form>
      {problem}
      <p className="visually-hidden" role="status">{found && found.entries.length > 0 ? strings.menu.hits(found.entries.length) : ""}</p>
      {found?.entries.length === 0 && <p className="empty">{words.registryNone}</p>}
      {found && found.entries.length > 0 && <ul className="rows">{found.entries.map((entry) => <EntryRow key={entry.id} entry={entry} isAdded={isThere(list, entry)} note={words.unchecked} onLook={() => onLook(entry, host)} />)}</ul>}
      {found?.next && <div><ActionButton small busyLabel={words.finding} action={() => more(found)}>{words.more}</ActionButton></div>}
    </section>
  );
}

const Outside = ({ address }: { address: string }) => <a className="full-address" href={address} target="_blank" rel="noopener noreferrer">{address}</a>;

/** What is known of one before anything is saved, and then the same steps as for one from a file. */
function EntryDialog({ entry, from, mayAdd, onClose }: Looked & { mayAdd: boolean; onClose: () => void }) {
  const { title, summary, id, publisher, repository, site, licence, version, hosts, notes, problem } = entry;
  // The names are those that were free when the person came here.
  const [ways] = useState(() => { const taken = takenNames(); return waysOf(entry).map((way) => ({ ...way, draft: { ...way.draft, name: freeName(way.draft.name, taken) } })); });
  const [wayId, setWayId] = useState(ways[0]?.id);
  const [service, setService] = useState<Service | null>(null);
  const draft = ways.find((each) => each.id === wayId)?.draft;
  const saved = (connectors: Connector[]): void => {
    onClose();
    const [first] = connectors;
    if (!first) return;
    showToast("info", strings.connectors.saved(first.name));
    // What comes next, such as agreeing to it, is offered on its own page.
    go({ screen: "connectors", id: first.id });
  };
  if (service) return <ServiceDialog service={service} onClose={onClose} />;
  const isRemote = draft?.transport.type === "remote";
  return (
    <Dialog wide title={title} onClose={onClose}>
      <p>{summary}</p>
      <dl className="facts-list">
        <Fact name={words.publisher}>{publisher}{from !== null && <> <code>{id}</code></>}</Fact>
        <Fact name={words.source}>{repository ? <Outside address={repository} /> : words.noSource}</Fact>
        {site && <Fact name={words.site}><Outside address={site} /></Fact>}
        {licence && <Fact name={words.licence}>{licence}</Fact>}
        <Fact name={words.version}>{version}</Fact>
        {draft && <Fact name={words.where}>{isRemote ? words.runsThere(hostOf(draft)) : words.runsHere}</Fact>}
        {draft && !isRemote && <Fact name={words.contacts}>{hosts.length > 0 && !hosts.some((each) => ways.some((way) => hostOf(way.draft) === each)) ? hosts.join(", ") : from === null && draft.wanted.length === 0 ? words.contactsNothing : words.contactsUnknown}</Fact>}
        {draft && <Fact name={words.asks}>{draft.wanted.map((want) => want.title).join(", ") || words.asksNothing}</Fact>}
      </dl>
      {notes.length > 0 && <ul className="plain-list">{notes.map((note) => <li key={note}>{note}</li>)}</ul>}
      <Trust entry={entry} from={from} />
      {!draft ? <Notice tone="warn"><strong>{words.cannot}</strong> {problem}</Notice> : !mayAdd ? <Notice icon="lock">{words.member}</Notice> : (
        <>
          {ways.length > 1 && <Choice label={words.way} value={wayId} options={ways} onChange={setWayId} />}
          <Drafts key={wayId} isPicked drafts={[draft]} onService={setService} onClose={onClose} onSaved={saved} />
        </>
      )}
      {(!draft || !mayAdd) && <div className="dialog-actions"><Button onClick={onClose}>{strings.close}</Button></div>}
    </Dialog>
  );
}

function Trust({ entry, from }: Looked) {
  if (from !== null) return <Notice tone="warn"><strong>{words.unchecked}.</strong> {words.uncheckedText(from)}</Notice>;
  const { checked, read } = entry as PickedServer;
  return checked ? <Notice>{words.checkedText(formatPlainDay(checked))}</Notice> : <Notice tone="warn"><strong>{words.untried}.</strong> {words.untriedText(formatPlainDay(read))}</Notice>;
}

/** A ready-made service with its own steps, the same as in the dialog for adding one. */
function ServiceDialog({ service, onClose }: { service: Service; onClose: () => void }) {
  const [added, setAdded] = useState<string | null>(null);
  if (added !== null) return <ServiceStart id={added} service={service} onClose={onClose} />;
  return <Dialog wide title={service.name} onClose={onClose}><ServicePage service={service} onClose={onClose} onSaved={({ id }) => setAdded(id)} /></Dialog>;
}
