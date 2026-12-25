import type { LibraryKind } from "@newharness/protocol";
import { useEffect, useRef } from "react";
import { ScreenHead } from "../conversation/conversation-screen.tsx";
import { closeEntry, createItem, idOf, library, look, more, openLibrary, setFilters, showEntry } from "../state/library.ts";
import { projects } from "../state/projects.ts";
import { route } from "../state/route.ts";
import { useFeature } from "../state/server-info.ts";
import { link } from "../state/session.ts";
import { useStore } from "../state/store.ts";
import { view } from "../state/view.ts";
import { strings } from "../strings.ts";
import { SelectField } from "../ui/field.tsx";
import { Icon } from "../ui/icons.tsx";
import { ActionButton, Loading, Notice } from "../ui/parts.tsx";
import { MyShares, SharedWithMeList } from "../shares/share-lists.tsx";
import { LibraryRow } from "./library-row.tsx";
import "../styles/library.css";

const words = strings.items.library;
const all = "";
const without = "-";
const kinds = Object.entries(strings.panel.types) as [LibraryKind, string][];

/** Everything the person made or brought along, in all chats and projects, and what stays without one. */
export function LibraryScreen() {
  const current = useStore(route);
  const id = current.screen === "library" ? current.id : null;
  const { filters, listed, entries, next, problem, missing } = useStore(library);
  const hasProjects = useFeature("projects");
  const allProjects = useStore(projects, (state) => state.list) ?? [];
  const online = useStore(link, ({ status }) => status === "open");
  const isShown = useStore(view, ({ panel }) => panel === "items");
  const wasShown = useRef(false);
  useEffect(openLibrary, []);
  useEffect(() => { if (online) void look(); }, [online]);
  // The same address again opens the item again.
  useEffect(() => { if (online && id !== null) void showEntry(id); }, [online, current, id]);
  useEffect(() => {
    if (wasShown.current && !isShown && id !== null) closeEntry(id);
    wasShown.current = isShown;
  }, [isShown, id]);
  const isFiltered = listed !== null && (listed.query.trim() !== "" || listed.kind !== null || listed.project !== null);
  const { project } = filters;
  return (
    <>
      <ScreenHead title={words.title} />
      <div className="screen-body library">
        <div className="row-actions">
          <ActionButton look="primary" icon="plus" action={() => createItem("markdown")}>{words.newDocument}</ActionButton>
          <ActionButton icon="plus" action={() => createItem("sheet")}>{words.newSheet}</ActionButton>
        </div>
        <SharedWithMeList />
        <div className="library-filters">
          <div className="search"><Icon name="search" size={16} /><input type="search" value={filters.query} onChange={(event) => setFilters({ query: event.target.value })} aria-label={words.search} placeholder={words.search} maxLength={300} /></div>
          <SelectField label={words.kind} value={filters.kind ?? all} onChange={(kind) => setFilters({ kind: kind === all ? null : (kind as LibraryKind) })}>
            <option value={all}>{words.allKinds}</option>
            {kinds.map(([kind, name]) => <option key={kind} value={kind}>{name}</option>)}
            <option value="file">{words.file}</option>
          </SelectField>
          {hasProjects && (
            <SelectField label={words.project} value={project === null ? all : project === "none" ? without : project.id} onChange={(chosen) => setFilters({ project: chosen === all ? null : chosen === without ? "none" : { id: chosen } })}>
              <option value={all}>{words.allProjects}</option>
              <option value={without}>{words.noProject}</option>
              {allProjects.map((each) => <option key={each.id} value={each.id}>{each.name}</option>)}
            </SelectField>
          )}
        </div>
        {missing !== null && missing === id && <Notice tone="warn"><span role="status">{words.missing}</span></Notice>}
        {problem && <Notice tone="error" action={<ActionButton small action={look}>{strings.retry}</ActionButton>}>{problem}</Notice>}
        {!entries && !problem && <Loading />}
        <p className="empty" role="status" hidden={entries?.length !== 0}>{entries?.length === 0 && (isFiltered ? words.nothing : words.empty)}</p>
        {entries && entries.length > 0 && <ul className="library-list" aria-label={words.title}>{entries.map((entry) => <LibraryRow key={idOf(entry)} entry={entry} isOpen={isShown && idOf(entry) === id} />)}</ul>}
        {next !== null && listed === filters && <ActionButton action={more}>{words.more}</ActionButton>}
        <MyShares />
      </div>
    </>
  );
}
