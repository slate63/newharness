import type { OfferedFolder, Result } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { attempt, call, explain } from "../state/calls.ts";
import { myFolders } from "../state/folders.ts";
import { useStore } from "../state/store.ts";
import { onUsersChanged } from "../state/users.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { useDraft } from "../ui/draft.ts";
import { ActionButton, Badge, Loading, Notice } from "../ui/parts.tsx";
import { Part } from "./part.tsx";
import "../styles/folders.css";

const words = strings.folders;
type Access = keyof typeof words.rights;
const rights = Object.keys(words.rights) as Access[];
type Offer = { access: Access; people: string[] };
type Person = { id: string; username: string };

/** Which folders of the server's machine people may work in, and who. */
export function FoldersPart() {
  // It is loaded anew whenever a folder is offered or not any more, here or elsewhere.
  const mine = useStore(myFolders);
  const [found, setFound] = useState<Result<"folders.list"> | null>(null);
  const [people, setPeople] = useState<Person[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let wanted = true;
    const load = (): void => void Promise.all([call("folders.list", {}), call("users.list", {})]).then(
      ([folders, users]) => { if (wanted) { setFound(folders); setPeople(users); setProblem(null); } },
      (error: unknown) => { if (wanted) setProblem(explain(error)); },
    );
    load();
    const stop = onUsersChanged(load);
    return () => { wanted = false; stop(); };
  }, [mine]);
  const saved = (folder: OfferedFolder): void => setFound((now) => now && { ...now, folders: now.folders.map((each) => (each.name === folder.name ? folder : each)) });
  return (
    <Part title={words.title} help={words.lead}>
      {!found || !people ? (problem ? <Notice tone="error">{problem}</Notice> : <Loading />) : found.folders.length === 0 ? <Notice>{words.notMounted(found.place)}</Notice> : (
        <>
          <ul className="rows">{found.folders.map((folder) => <FolderRow key={folder.name} folder={folder} everyone={people} onSaved={saved} />)}</ul>
          {found.more && <p className="help">{words.more}</p>}
          <p className="help">{words.peopleHelp}</p>
          <p className="help">{words.toModel}</p>
          <p className="help">{words.noUndoYet}</p>
        </>
      )}
    </Part>
  );
}

const offerOf = ({ people, writable }: OfferedFolder): Offer => ({ access: people.length === 0 ? "off" : writable ? "change" : "read", people: people.toSorted() });
/** Off means nobody, whoever is still ticked. */
const toSave = ({ access, people }: Offer): Offer => ({ access, people: access === "off" ? [] : people.toSorted() });

function FolderRow({ folder, everyone, onSaved }: { folder: OfferedFolder; everyone: Person[]; onSaved: (folder: OfferedFolder) => void }) {
  const { name, state, empty } = folder;
  const saved = offerOf(folder);
  const [draft, setDraft] = useDraft(saved, toSave);
  const [problem, setProblem] = useState<string | null>(null);
  const offer = toSave(draft);
  const changed = JSON.stringify(offer) !== JSON.stringify(saved);
  const change = (next: Partial<Offer>): void => { setProblem(null); setDraft((now) => ({ ...now, ...next })); };
  const save = (): Promise<unknown> => attempt(async () => {
    setProblem(null);
    onSaved(await call("folders.save", { name, writable: offer.access === "change", people: offer.people }));
  }, setProblem);
  const said = problem ?? folder.problem;
  return (
    <li className="offered-folder">
      <h3>{name}</h3>
      <div className="field">
        {/* What cannot be used can still be taken back. */}
        <select aria-label={words.access(name)} value={draft.access} disabled={saved.access === "off" && draft.access === "off" && state !== "ready"} onChange={(event) => change({ access: event.target.value as Access })}>
          {rights.map((each) => <option key={each} value={each}>{words.rights[each]}</option>)}
        </select>
      </div>
      <div className="offered-state" role="status">{said ? <p className="problem">{said}</p> : <Badge tone="ok">{words.ready}</Badge>}</div>
      {draft.access !== "off" && (
        <fieldset className="offered-people">
          <legend>{words.people}</legend>
          <div>
            {everyone.map(({ id, username }) => (
              <label key={id} className="radio"><input type="checkbox" checked={draft.people.includes(id)} onChange={(event) => change({ people: event.target.checked ? [...draft.people, id] : draft.people.filter((each) => each !== id) })} /><span>{username}</span></label>
            ))}
          </div>
          {empty && <p className="help">{words.empty}</p>}
        </fieldset>
      )}
      {changed && (
        <div className="part-actions">
          <ActionButton small look="primary" blocked={offer.access !== "off" && offer.people.length === 0 ? words.nobody : null} action={save}>{strings.save}</ActionButton>
          <Button small onClick={() => { setProblem(null); setDraft(saved); }}>{strings.cancel}</Button>
          <span className="help">{offer.access !== "off" && offer.people.length === 0 ? words.nobody : strings.settings.unsaved}</span>
        </div>
      )}
    </li>
  );
}
