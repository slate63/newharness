import type { Conversation, SearchHit } from "@newharness/protocol";
import { useEffect, useId, useMemo, useState } from "react";
import { attempt, call, explain } from "../state/calls.ts";
import { conversations, groupConversations, loadArchive } from "../state/conversations.ts";
import { route, routeAddress } from "../state/route.ts";
import { serverInfo, useFeature } from "../state/server-info.ts";
import { projects } from "../state/projects.ts";
import { useFactoryWaits } from "../state/factory.ts";
import { ProjectNameDialog } from "../projects/dialogs.tsx";
import { useStore } from "../state/store.ts";
import { setMenuOpen } from "../state/view.ts";
import { useWaiting } from "../state/waiting.ts";
import { entryOf } from "../settings/menu.ts";
import { strings } from "../strings.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { formatWhen } from "../ui/format.ts";
import { Icon, Mark } from "../ui/icons.tsx";
import { Badge, Loading } from "../ui/parts.tsx";
import { ConversationRow } from "./conversation-row.tsx";
import { NetworkStatus } from "./status.tsx";

const words = strings.menu;

export function Sidebar() {
  const [query, setQuery] = useState("");
  const hasAgent = useFeature("agent");
  const hasItems = useFeature("panel");
  const inLibrary = useStore(route, ({ screen }) => screen === "library");
  return (
    <>
      <div className="sidebar-head">
        <p className="sidebar-name"><Mark />{strings.app}</p>
        <IconButton icon="close" className="only-narrow" label={words.close} onClick={() => setMenuOpen(false)} />
      </div>
      <div className="sidebar-actions">
        <div className="start-buttons">
          <a className="button button-primary" href={routeAddress({ screen: "new" })}><Icon name="plus" />{words.newChat}</a>
          {hasAgent && <a className="button" href={routeAddress({ screen: "agent" })} aria-label={strings.agent.newTitle}><Icon name="agent" />{strings.agent.newShort}</a>}
        </div>
        <div className="search">
          <Icon name="search" size={16} />
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label={words.search} placeholder={words.search} maxLength={300} />
        </div>
        {hasItems && <a className="side-link" href={routeAddress({ screen: "library", id: null })} aria-current={inLibrary ? "page" : undefined}><Icon name="library" />{strings.items.library.title}</a>}
        <FactoryLink />
      </div>
      <nav className="sidebar-list" aria-label={words.conversations}>{query.trim() ? <SearchResults query={query.trim()} /> : <><ProjectList /><ConversationList /></>}</nav>
      <SidebarFoot />
    </>
  );
}

/** Where bug reports are repaired, with the number of work orders that need the person. */
function FactoryLink() {
  const offered = useFeature("factory");
  const isHere = useStore(route, ({ screen }) => screen === "factory" || screen === "order");
  const waits = useFactoryWaits();
  return offered && <a className="side-link" href={routeAddress({ screen: "factory" })} aria-current={isHere ? "page" : undefined} aria-label={strings.factory.link(waits)}><Icon name="tool" />{strings.factory.title}{waits > 0 && <Badge tone="warn">{waits}</Badge>}</a>;
}

/** Everything but the conversations is in the settings, so this says whose they are and whether something there waits. */
function SidebarFoot() {
  const username = useStore(serverInfo, (state) => state.info?.user.username ?? "");
  const inSettings = useStore(route, (current) => entryOf(current) !== undefined);
  const { jobs, memory } = useWaiting();
  const waiting = jobs + memory;
  return (
    <div className="sidebar-foot">
      <div className="sidebar-status"><NetworkStatus /></div>
      <a className="side-link" href={routeAddress({ screen: "settings", section: null })} aria-current={inSettings ? "page" : undefined} aria-label={words.settingsFor(username, waiting)}>
        <Icon name="settings" />
        <span className="account-name">{words.settings}<small>{username}</small></span>
        {waiting > 0 && <Badge tone="warn">{waiting}</Badge>}
      </a>
    </div>
  );
}

function ProjectList() {
  const offered = useFeature("projects");
  const list = useStore(projects, (state) => state.list);
  const current = useStore(route, (now) => (now.screen === "project" ? now.id : null));
  const [naming, setNaming] = useState(false);
  const id = useId();
  if (!offered) return null;
  return (
    <section aria-labelledby={id}>
      <div className="section-head"><h2 id={id} className="section-title">{strings.projects.title}</h2><IconButton small icon="plus" label={strings.projects.new} needsServer onClick={() => setNaming(true)} /></div>
      {list?.length === 0 && <p className="empty">{strings.projects.empty}</p>}
      <ul>
        {list?.map((project) => (
          <li key={project.id}><a className="side-link" href={routeAddress({ screen: "project", id: project.id })} aria-current={project.id === current ? "page" : undefined} title={project.name}><Icon name="folder" size={16} /><span className="row-title" dir="auto">{project.name}</span></a></li>
        ))}
      </ul>
      {naming && <ProjectNameDialog onClose={() => setNaming(false)} />}
    </section>
  );
}

function ConversationList() {
  const { byId, loaded, archiveLoaded } = useStore(conversations);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const all = useMemo(() => Object.values(byId), [byId]);
  const groups = groupConversations(all);
  const archived = all.filter((conversation) => conversation.archived).toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (!loaded) return <Loading />;
  return (
    <>
      {groups.length === 0 && <p className="empty">{words.empty}</p>}
      {groups.map((group) => <Section key={group.key} title={words[group.key]} list={group.list} />)}
      <Button look="quiet" small needsServer className="archive-toggle" icon={archiveOpen ? "chevronDown" : "chevronRight"} aria-expanded={archiveOpen}
        onClick={() => {
          setArchiveOpen(!archiveOpen);
          if (!archiveOpen) void attempt(loadArchive);
        }}
      >{archiveOpen ? words.hideArchived : words.showArchived}</Button>
      {archiveOpen && (archived.length > 0 ? <Section title={words.archived} list={archived} /> : archiveLoaded ? <p className="empty">{words.noArchived}</p> : <Loading />)}
    </>
  );
}

function Section({ title, list }: { title: string; list: Conversation[] }) {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="section-title">{title}</h2>
      <ul>{list.map((conversation) => <ConversationRow key={conversation.id} conversation={conversation} />)}</ul>
    </section>
  );
}

function SearchResults({ query }: { query: string }) {
  const [state, setState] = useState<{ query: string; hits: SearchHit[] | null; problem: string | null }>({ query: "", hits: null, problem: null });
  useEffect(() => {
    let wanted = true;
    const timer = setTimeout(() => {
      call("search", { query }).then(
        (hits) => wanted && setState({ query, hits, problem: null }),
        (error: unknown) => wanted && setState({ query, hits: null, problem: explain(error) }),
      );
    }, 250);
    return () => {
      wanted = false;
      clearTimeout(timer);
    };
  }, [query]);
  if (state.problem) return <p className="problem" role="alert">{state.problem}</p>;
  if (!state.hits) return <Loading />;
  return (
    <>
      <p className="section-title" role="status">{state.hits.length === 0 ? words.noHits : words.hits(state.hits.length)}</p>
      <ul>
        {state.hits.map((hit) => (
          <li key={`${hit.conversationId}-${hit.eventId}`} className="hit">
            <a href={routeAddress({ screen: "conversation", id: hit.conversationId, ...(hit.eventId !== null && { eventId: hit.eventId }) })} onClick={() => setMenuOpen(false)}>
              <span className="row-title" dir="auto">{hit.title || words.untitled}</span>
              <span className="hit-text" dir="auto">{hit.excerpt}</span>
              <small>{formatWhen(hit.at)}</small>
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}
