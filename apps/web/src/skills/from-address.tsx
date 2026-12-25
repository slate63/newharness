import type { OpenedRepository } from "@newharness/protocol";
import { useState } from "react";
import { attempt, Cancelled, explain } from "../state/calls.ts";
import { skillSources, closeCopy, keepSource, lookAt, openAddress, sourceName } from "../state/skill-sources.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { TextField } from "../ui/field.tsx";
import { formatAgo, formatTokens } from "../ui/format.ts";
import { Icon } from "../ui/icons.tsx";
import { ActionButton, Badge, Notice } from "../ui/parts.tsx";

const words = strings.skillSources;

/** Asks for the address of a repository. One skill in it is shown at once; of several the person chooses. */
export function AddressDialog({ projectId, onClose }: { projectId: string | null; onClose: () => void }) {
  const [address, setAddress] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState<OpenedRepository | null>(null);
  if (opened) return <RepositoryDialog opened={opened} projectId={projectId} onClose={() => { closeCopy(); onClose(); }} />;
  const open = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      const found = await openAddress(address, projectId);
      if (found) setOpened(found); else onClose();
    } catch (error) { if (!(error instanceof Cancelled)) setProblem(explain(error)); } finally { setBusy(false); }
  };
  const blocked = busy ? words.opening : !address.trim() ? strings.passwords.required : null;
  return (
    <Dialog title={words.addressTitle} onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); if (!blocked) void open(); }}>
        <TextField label={words.address} value={address} onChange={setAddress} help={words.addressHelp} problem={problem} spellCheck={false} autoCapitalize="none" autoComplete="off" autoFocus maxLength={2000} />
        <div className="dialog-actions">
          <Button onClick={onClose}>{strings.cancel}</Button>
          <Button type="submit" look="primary" needsServer blocked={blocked}>{busy ? words.opening : words.open}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** The skills of one repository, as they were when it was read. Opening one fetches that same version. */
export function RepositoryDialog({ opened, projectId, onClose }: { opened: OpenedRepository; projectId: string | null; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const kept = useStore(skillSources, ({ sources }) => sources?.some(({ url }) => url === opened.url) ?? false);
  const name = sourceName(opened), wanted = query.trim().toLowerCase();
  const found = wanted ? opened.skills.filter((skill) => `${skill.name} ${skill.description} ${skill.folder}`.toLowerCase().includes(wanted)) : opened.skills;
  return (
    <Dialog wide title={name} onClose={onClose}>
      <p className="facts"><span>{words.found(opened.skills.length)}</span><span>{words.read(formatAgo(opened.readAt))}</span><span className="mono">{words.versionOf(opened.commit.slice(0, 12), opened.ref)}</span></p>
      <div className="skill-actions">
        <div className="search"><Icon name="search" size={16} /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label={words.search} placeholder={words.search} /></div>
        {!kept && <ActionButton busyLabel={words.keeping} action={() => attempt(async () => { await keepSource(opened); showToast("info", words.kept(name)); })}>{words.keep}</ActionButton>}
      </div>
      <p className="visually-hidden" role="status">{wanted ? strings.menu.hits(found.length) : ""}</p>
      {found.length === 0 && <p className="empty">{words.noHits}</p>}
      <ul className="rows">
        {found.map((skill) => (
          <li key={skill.folder} className="row-card">
            <div className="row-main">
              <h3>{skill.name}</h3>
              {skill.description && <p className="skill-text">{skill.description}</p>}
              <p className="facts">{skill.folder && <span><code>{skill.folder}</code></span>}{!skill.problem && <span>{words.tokens(formatTokens(skill.tokens))}</span>}{skill.licence && <span>{skill.licence}</span>}</p>
              {skill.problem && <p className="badges"><Badge tone="warn">{skill.problem}</Badge></p>}
            </div>
            <div className="row-actions"><ActionButton small busyLabel={words.looking} aria-label={words.lookAt(skill.name)} blocked={skill.problem || null} action={() => attempt(() => lookAt(opened, skill.folder, projectId))}>{words.look}</ActionButton></div>
          </li>
        ))}
      </ul>
      <div className="dialog-actions dialog-actions-stay"><Button onClick={onClose}>{strings.close}</Button></div>
    </Dialog>
  );
}

/** What could not be asked, said by name. */
export function Problems({ list }: { list: { name: string; text: string }[] }) {
  return list.length > 0 && <Notice tone="warn"><strong>{words.problems}</strong><ul className="plain-list">{list.map(({ name, text }, index) => <li key={index}>{words.problem(name, text)}</li>)}</ul></Notice>;
}
