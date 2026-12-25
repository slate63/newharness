import type { Memory, UserSettings } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { saveTicket } from "../host.ts";
import { ScreenHead } from "../conversation/conversation-screen.tsx";
import { Part } from "../settings/part.tsx";
import { attempt, call, explain } from "../state/calls.ts";
import { loadProposals, memory } from "../state/memory.ts";
import { preferences, updatePreferences } from "../state/preferences.ts";
import { routeAddress } from "../state/route.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { Switch, TextField } from "../ui/field.tsx";
import { formatWhen } from "../ui/format.ts";
import { Icon } from "../ui/icons.tsx";
import { Loading, Notice } from "../ui/parts.tsx";
import { ImportDialog } from "./import-dialog.tsx";
import { ProposalCard } from "./proposals.tsx";

const words = strings.memory;

export function MemoryScreen() {
  const { proposals, changes } = useStore(memory);
  const settings = useStore(preferences, (state) => state.settings);
  const [query, setQuery] = useState("");
  const [own, setOwn] = useState(0);
  const [forgetting, setForgetting] = useState(false);
  const [importing, setImporting] = useState(false);
  const { list, problem } = useMemories(query.trim(), changes + own);
  const reload = (): void => setOwn((count) => count + 1);
  const forget = async (): Promise<void> => {
    await attempt(async () => {
      await call("memory.forgetEverything", {});
      await loadProposals();
    });
    setForgetting(false);
  };
  return (
    <>
      <ScreenHead title={words.title} />
      <div className="screen-body memory-screen">
        <p>{words.lead}</p>
        {proposals.length > 0 && (
          <section id="proposals" tabIndex={-1} aria-label={words.proposals}>
            <h2 className="group-title">{words.proposals}</h2>
            <div className="proposal-list">{proposals.map((proposal) => <ProposalCard key={proposal.id} proposal={proposal} />)}</div>
          </section>
        )}
        <section aria-label={words.list}>
          <h2 className="group-title">{words.list}</h2>
          <AddMemory onAdded={reload} />
          <div className="import-buttons">
            <Button needsServer onClick={() => setImporting(true)}>{strings.import.open}</Button>
            <Button needsServer icon="down" onClick={() => void attempt(async () => saveTicket((await call("memory.export", {})).ticket))}>{strings.import.download}</Button>
          </div>
          <div className="search"><Icon name="search" size={16} /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label={words.search} placeholder={words.search} maxLength={300} /></div>
          {problem && <Notice tone="error" action={<Button small onClick={reload}>{strings.retry}</Button>}>{problem}</Notice>}
          {!list && !problem && <Loading />}
          {list?.length === 0 && <p className="empty" role="status">{query.trim() ? words.noHits : words.empty}</p>}
          <ul className="rows">{list?.map((entry) => <MemoryRow key={entry.id} entry={entry} onChanged={reload} />)}</ul>
        </section>
        {settings && <MemorySettings value={settings.memory} pastChats={settings.pastChats} />}
        <Part title={words.forget} help={words.staysInOld}><Button look="danger" needsServer onClick={() => setForgetting(true)}>{words.forget}</Button></Part>
      </div>
      {importing && <ImportDialog onClose={() => setImporting(false)} onKept={reload} />}
      {forgetting && <ConfirmDialog danger title={words.forgetTitle} text={<>{words.forgetText} {words.staysInOld}</>} action={words.forget} onClose={() => setForgetting(false)} onConfirm={() => void forget()} />}
    </>
  );
}

/** Searches as the user types, and again whenever `version` says something changed. The old list stays until the new one is there. */
function useMemories(query: string, version: number): { list: Memory[] | null; problem: string | null } {
  const [state, setState] = useState<{ list: Memory[] | null; problem: string | null }>({ list: null, problem: null });
  useEffect(() => {
    let wanted = true;
    const timer = setTimeout(() => {
      call("memory.list", query ? { query } : {}).then((list) => wanted && setState({ list, problem: null }), (error: unknown) => wanted && setState((previous) => ({ ...previous, problem: explain(error) })));
    }, query ? 250 : 0);
    return () => {
      wanted = false;
      clearTimeout(timer);
    };
  }, [query, version]);
  return state;
}

function AddMemory({ onAdded }: { onAdded: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const add = async (): Promise<void> => {
    setBusy(true);
    const added = await attempt(() => call("memory.add", { text: text.trim() }));
    setBusy(false);
    if (!added) return;
    setText("");
    onAdded();
  };
  const blocked = busy ? strings.saving : text.trim() ? null : strings.passwords.required;
  return (
    <form className="add-memory" onSubmit={(event) => { event.preventDefault(); if (!blocked) void add(); }}>
      <TextField label={words.addLabel} help={words.addHelp} value={text} onChange={setText} maxLength={500} autoComplete="off" />
      <Button type="submit" icon="plus" needsServer blocked={blocked}>{words.add}</Button>
    </form>
  );
}

function MemoryRow({ entry, onChanged }: { entry: Memory; onChanged: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [takingBack, setTakingBack] = useState(false);
  const { id, conversationId, conversationTitle, source, importId } = entry;
  const save = async (): Promise<void> => {
    if (!text?.trim() || !(await attempt(() => call("memory.edit", { id, text: text.trim() })))) return;
    setText(null);
    onChanged();
  };
  const takeBack = async (): Promise<void> => {
    const outcome = importId && (await attempt(() => call("memory.undoImport", { importId })));
    if (outcome) showToast("info", strings.import.removed(outcome.removed, outcome.left));
    setTakingBack(false);
    onChanged();
  };
  const remove = async (): Promise<void> => {
    await attempt(() => call("memory.delete", { id }));
    setDeleting(false);
    onChanged();
  };
  return (
    <li className="row-card">
      {text === null ? (
        <>
          <div className="row-main">
            <p className="memory-text" dir="auto">{entry.text}</p>
            <p className="facts"><span>{conversationId && conversationTitle ? <a href={routeAddress({ screen: "conversation", id: conversationId })}>{words.from(conversationTitle)}</a> : source ? strings.import.from(source) : words.fromYou}</span><span>{words.kept(formatWhen(entry.createdAt))}</span></p>
          </div>
          <div className="row-actions">
            {source && importId && <Button small look="quiet" needsServer onClick={() => setTakingBack(true)}>{strings.import.takeBack}</Button>}
            <IconButton small icon="edit" label={words.edit(entry.text)} hint={strings.edit} needsServer onClick={() => setText(entry.text)} />
            <IconButton small icon="close" label={words.delete(entry.text)} hint={strings.menu.delete} needsServer onClick={() => setDeleting(true)} />
          </div>
        </>
      ) : (
        <form className="add-memory" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <TextField label={words.addLabel} value={text} onChange={setText} maxLength={500} autoFocus onKeyDown={(event) => event.key === "Escape" && setText(null)} />
          <div className="row-actions"><Button type="submit" look="primary" needsServer blocked={text.trim() ? null : strings.passwords.required}>{strings.save}</Button><Button onClick={() => setText(null)}>{strings.cancel}</Button></div>
        </form>
      )}
      {takingBack && source && <ConfirmDialog danger title={strings.import.takeBackTitle} text={<>{strings.import.takeBackText(source)} {words.staysInOld}</>} action={strings.import.takeBack} onClose={() => setTakingBack(false)} onConfirm={() => void takeBack()} />}
      {deleting && <ConfirmDialog danger title={words.deleteTitle} text={<>{entry.text}<br />{words.staysInOld}</>} action={strings.menu.delete} onClose={() => setDeleting(false)} onConfirm={() => void remove()} />}
    </li>
  );
}

function MemorySettings({ value, pastChats }: { value: UserSettings["memory"]; pastChats: boolean }) {
  const change = (next: Partial<UserSettings["memory"]>): Promise<unknown> => attempt(() => updatePreferences({ memory: { ...value, ...next } }));
  return (
    <Part title={words.settings}>
      <Switch label={words.enabled} help={words.enabledHelp} checked={value.enabled} onChange={(enabled) => change({ enabled })} />
      <Switch label={words.approval} help={words.approvalHelp} checked={value.approval} onChange={(approval) => change({ approval })} />
      <Switch label={strings.chats.lookThrough} help={strings.chats.lookThroughHelp} checked={pastChats} onChange={(next) => attempt(() => updatePreferences({ pastChats: next }))} />
    </Part>
  );
}
