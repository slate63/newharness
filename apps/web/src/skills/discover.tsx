import type { SkillSource, PickedSkill, Result, SkillCategory } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { attempt, call, Cancelled, explain } from "../state/calls.ts";
import { allowHosts, skillSources, closeCopy, keepSource, loadPicked, loadSources, removeSource, sourceName } from "../state/skill-sources.ts";
import { useIsAdministrator } from "../state/server-info.ts";
import { reviewFetched, useSkillList } from "../state/skills.ts";
import { link } from "../state/session.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { RequestError } from "../protocol-client.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { formatAgo, formatPlainDay, formatTokens } from "../ui/format.ts";
import { Icon } from "../ui/icons.tsx";
import { ActionButton, Badge, Loading, Notice } from "../ui/parts.tsx";
import { AddressDialog, RepositoryDialog } from "./from-address.tsx";

const words = strings.skillSources;
const categories: SkillCategory[] = ["writing", "thinking", "learning", "design", "coding"];
/** From here on small models choose among skills less reliably. */
const manySkills = 20;

/** Skills to find and add. Opening this asks nobody: a git host is asked only when the person looks at a skill or opens a source. */
export function Discover() {
  const { picked, sources } = useStore(skillSources);
  const online = useStore(link, ({ status }) => status === "open");
  const on = useSkillList(null)?.filter(({ enabled }) => enabled).length ?? 0;
  useEffect(() => { if (online) void attempt(async () => { await Promise.all([loadPicked(), loadSources()]); }); }, [online]);
  if (!picked || !sources) return <Loading />;
  return (
    <>
      <p>{words.lead}</p>
      <p className="help">{words.switchedOn(on)} {on >= manySkills && words.many}</p>
      {picked.offline && <Notice icon="offline">{words.offline}</Notice>}
      <ClosedHosts closed={picked.closed} />
      <Picked {...picked} />
      <Sources list={sources} offline={picked.offline} />
    </>
  );
}

function ClosedHosts({ closed }: { closed: string[] }) {
  const isAdministrator = useIsAdministrator(), hosts = closed.join(", ");
  if (closed.length === 0) return null;
  if (!isAdministrator) return <Notice tone="warn">{words.closed(hosts)}</Notice>;
  return <Notice action={<ActionButton small action={() => attempt(() => allowHosts(closed))}>{words.allow(hosts)}</ActionButton>}>{words.closedForMembers(hosts)}</Notice>;
}

function Picked({ skills, offline, closed }: Result<"skillSources.picked">) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<SkillCategory | null>(null);
  const [gone, setGone] = useState<PickedSkill | null>(null);
  const isAdministrator = useIsAdministrator();
  const wanted = query.trim().toLowerCase();
  const found = skills.filter((skill) => (category === null || skill.category === category) && `${skill.name} ${skill.text} ${skill.repository}`.toLowerCase().includes(wanted));
  const look = async (skill: PickedSkill, newest: boolean): Promise<void> => {
    try { await reviewFetched({ from: "picked", name: skill.name, newest }, null); } catch (error) {
      if (error instanceof Cancelled) return;
      if (!newest && error instanceof RequestError && error.code === "not-found") setGone(skill); else showToast("error", explain(error));
    }
  };
  const blockedFor = ({ address }: PickedSkill): string | null => {
    const host = new URL(address).hostname;
    return offline ? words.offline : closed.includes(host) && !isAdministrator ? words.closed(host) : null;
  };
  return (
    <section aria-label={words.picked}>
      <h2 className="group-title">{words.picked}</h2>
      <div className="skill-actions">
        <div className="search"><Icon name="search" size={16} /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label={words.search} placeholder={words.search} /></div>
        <div className="segments" role="group" aria-label={words.categoriesLabel}>
          <Button small aria-pressed={category === null} onClick={() => setCategory(null)}>{words.all}</Button>
          {categories.map((each) => <Button key={each} small aria-pressed={category === each} onClick={() => setCategory(each)}>{words.categories[each]}</Button>)}
        </div>
      </div>
      <p className="visually-hidden" role="status">{wanted || category ? strings.menu.hits(found.length) : ""}</p>
      {found.length === 0 && <p className="empty">{words.noHits}</p>}
      <ul className="rows">
        {found.map((skill) => (
          <li key={skill.name} className="row-card">
            <div className="row-main">
              <h3>{skill.name}</h3>
              <p className="skill-text">{skill.text}</p>
              <p className="facts" title={words.checked(formatPlainDay(skill.checked))}><span>{skill.repository}</span><span>{skill.licence}</span><span>{words.tokens(formatTokens(skill.tokens))}</span>{skill.notes.map((note) => <span key={note}>{note}</span>)}</p>
            </div>
            <div className="row-actions">{skill.added ? <Badge tone="ok">{words.added}</Badge> : <ActionButton small busyLabel={words.looking} aria-label={words.lookAt(skill.name)} blocked={blockedFor(skill)} action={() => look(skill, false)}>{words.look}</ActionButton>}</div>
          </li>
        ))}
      </ul>
      {gone && <ConfirmDialog title={words.gone} text={words.goneText} action={words.newest} onClose={() => setGone(null)} onConfirm={() => { setGone(null); void look(gone, true); }} />}
    </section>
  );
}

function Sources({ list, offline }: { list: SkillSource[]; offline: boolean }) {
  const [adding, setAdding] = useState(false);
  const [openedId, setOpenedId] = useState<string | null>(null);
  const [removing, setRemoving] = useState<SkillSource | null>(null);
  const opened = list.find(({ id }) => id === openedId);
  const blocked = offline ? words.offline : null;
  const readAgain = (source: SkillSource): Promise<unknown> => attempt(async () => {
    await keepSource(await call("skillSources.open", { address: source.url }));
    showToast("info", words.newestRead);
  });
  return (
    <section aria-label={words.sources}>
      <h2 className="group-title">{words.sources}</h2>
      <div className="skill-actions"><Button icon="plus" needsServer blocked={blocked} onClick={() => setAdding(true)}>{words.fromAddress}</Button></div>
      {list.length === 0 ? <p className="empty">{words.noSources}</p> : (
        <ul className="rows">
          {list.map((source) => (
            <li key={source.id} className="row-card">
              <div className="row-main">
                <h3>{sourceName(source)}</h3>
                <p className="facts"><span>{words.found(source.skills.length)}</span><span>{words.read(formatAgo(source.readAt))}</span>{source.ref !== null && <span>{source.ref}</span>}{source.folder && <span><code>{source.folder}</code></span>}</p>
              </div>
              <div className="row-actions">
                <Button small onClick={() => setOpenedId(source.id)}>{words.openSource}</Button>
                <ActionButton small look="quiet" busyLabel={words.reading} blocked={blocked} action={() => readAgain(source)}>{words.readAgain}</ActionButton>
                <Button small look="quiet" needsServer onClick={() => setRemoving(source)}>{words.remove}</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {adding && <AddressDialog projectId={null} onClose={() => setAdding(false)} />}
      {opened && <RepositoryDialog opened={opened} projectId={null} onClose={() => { closeCopy(); setOpenedId(null); }} />}
      {removing && <ConfirmDialog danger title={words.removeTitle(sourceName(removing))} text={words.removeText} action={words.remove} onClose={() => setRemoving(null)} onConfirm={() => { void attempt(() => removeSource(removing.id)); setRemoving(null); }} />}
    </section>
  );
}
