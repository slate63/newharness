import type { MemoryDrafts, Result } from "@newharness/protocol";
import { useEffect, useRef, useState } from "react";
import { uploadMemories } from "../protocol-client.ts";
import { attempt, call, explain } from "../state/calls.ts";
import { preferences } from "../state/preferences.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { ActionButton, CopyButton, Notice } from "../ui/parts.tsx";
import { Button, IconButton } from "../ui/button.tsx";
import { ConfirmDialog, Dialog } from "../ui/dialog.tsx";
import { TextArea, TextField } from "../ui/field.tsx";
import { added, canTick, edited, hasProse, type Line, linesOf, piecesOf, ticked, tickedAll, withoutSplit } from "./import-list.ts";

const words = strings.import;
/** The most that the server reads as text, and takes in one request. */
const longestText = 200_000, atATime = 500;

type Outcome = Pick<Result<"memory.import">, "kept" | "known" | "refused">;
/** What was read. `text` is there when it could be split into facts. */
type Found = Omit<MemoryDrafts, "drafts"> & { from: string | File; skip: number; read: number; text: string | null };

/** The text of what was read, if the page has it and it holds more than a list. */
async function proseOf(from: string | File): Promise<string | null> {
  const text = typeof from === "string" ? from : /\.(?:txt|md)$/i.test(from.name) && from.size <= longestText ? await from.text() : "";
  return hasProse(text) ? text : null;
}

export function ImportDialog({ onClose, onKept }: { onClose: () => void; onKept: () => void }) {
  const off = useStore(preferences, (state) => state.settings?.memory.enabled === false);
  const [source, setSource] = useState<string>(words.sourceStart);
  const [pasted, setPasted] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => { if (found || outcome) { heading.current?.focus({ preventScroll: true }); heading.current?.scrollIntoView({ block: "start" }); } }, [found, outcome]);
  const read = async (from: string | File, skip = 0): Promise<void> => {
    setProblem(null);
    await attempt(async () => {
      const { drafts, ...rest } = typeof from === "string" ? await call("memory.readImport", { text: from, ...(skip && { skip }) }) : await uploadMemories(from, skip);
      setFound({ ...rest, from, skip, read: drafts.length, text: skip ? null : await proseOf(from) });
      setLines(linesOf(drafts));
      setOutcome(null);
    }, setProblem);
  };
  const keep = async (): Promise<void> => {
    const chosen = ticked(lines).map(({ text, at }) => ({ text, at }));
    const all: Outcome = { kept: 0, known: 0, refused: [] };
    setProblem(null);
    await attempt(async () => {
      for (let at = 0; at < chosen.length; at += atATime) {
        const { kept, known, refused } = await call("memory.import", { source: source.trim(), items: chosen.slice(at, at + atATime) });
        all.kept += kept;
        all.known += known;
        all.refused.push(...refused);
      }
      setLines([]);
      setOutcome(all);
    }, setProblem);
    if (all.kept) onKept();
  };
  const close = (): void => (lines.length ? setLeaving(true) : onClose());
  const count = ticked(lines).length;
  const next = found && found.left > 0 ? found : null;
  return (
    <Dialog wide title={words.open} onClose={close} unsaved={!found && pasted.trim() !== ""}>
      {off && <Notice>{words.off}</Notice>}
      <TextField label={words.source} help={words.sourceHelp} value={source} onChange={setSource} maxLength={60} autoComplete="off" />
      <div className="import-ask">
        <p>{words.ask}</p>
        <CopyButton look="plain" text={words.question} label={words.copy} />
        <blockquote tabIndex={0} aria-label={words.ask}>{words.question}</blockquote>
      </div>
      <TextArea label={words.list} rows={5} value={pasted} onChange={setPasted} maxLength={longestText} spellCheck={false} />
      <div className="import-read">
        <ActionButton look={lines.length ? "plain" : "primary"} blocked={pasted.trim() ? null : words.nothing} busyLabel={words.reading} action={() => read(pasted)}>{words.read}</ActionButton>
        <span>{words.or}</span>
        <Button needsServer hint={words.chooseHelp} onClick={() => file.current?.click()}>{words.choose}</Button>
        <input ref={file} type="file" hidden accept=".txt,.md,.json,.zip" onChange={(event) => { const [chosen] = event.target.files ?? []; event.target.value = ""; if (chosen) void read(chosen); }} />
      </div>
      {problem && <Notice tone="error">{problem}</Notice>}
      {outcome && (
        <section className="import-found">
          <h3 ref={heading} tabIndex={-1} role="status">{words.kept(outcome.kept)}{outcome.known > 0 && ` ${words.had(outcome.known)}`}</h3>
          {outcome.refused.length > 0 && <><p>{words.refused(outcome.refused.length)}</p><ul className="import-lines">{outcome.refused.map((line, index) => <li key={index}><div><p>{line.text}</p><p className="help">{line.why}</p></div></li>)}</ul></>}
        </section>
      )}
      {found && lines.length > 0 && (
        <section className="import-found" aria-label={words.found}>
          <div className="import-head">
            <h3 ref={heading} tabIndex={-1}>{words.count(lines.length, count)}</h3>
            <Button small look="quiet" onClick={() => setLines(tickedAll(lines, true))}>{words.all}</Button>
            <Button small look="quiet" onClick={() => setLines(tickedAll(lines, false))}>{words.none}</Button>
          </div>
          {next && <Notice>{words.part(next.skip + next.read, next.total)}</Notice>}
          {found.splitBy && found.text && <Split key={found.text} text={found.text} by={found.splitBy} first={found.read} change={setLines} />}
          <ul className="import-lines">{lines.map((line) => <DraftRow key={line.key} line={line} onChange={(changed) => setLines((all) => all.map((each) => (each.key === changed.key ? changed : each)))} />)}</ul>
        </section>
      )}
      {(lines.length > 0 || outcome) && (
        <div className="dialog-actions dialog-actions-stay">
          {outcome && !lines.length && <Button look={next ? "plain" : "primary"} onClick={onClose}>{strings.close}</Button>}
          {outcome && next && <ActionButton look="primary" busyLabel={words.reading} action={() => read(next.from, next.skip + next.read)}>{words.next(next.left)}</ActionButton>}
          {lines.length > 0 && <ActionButton look="primary" blocked={!count ? words.tickFirst : source.trim() ? null : words.noSource} busyLabel={words.keeping} action={keep}>{words.keep(count)}</ActionButton>}
        </div>
      )}
      {leaving && <ConfirmDialog danger title={words.leave} text={words.leaveText} action={words.leaveAction} onClose={() => setLeaving(false)} onConfirm={onClose} />}
    </Dialog>
  );
}

function DraftRow({ line, onChange }: { line: Line; onChange: (line: Line) => void }) {
  const [text, setText] = useState<string | null>(null);
  const done = (): void => { if (text !== null) onChange(edited(line, text)); setText(null); };
  const why = line.state === "new" ? null : line.state === "similar" ? words.like(line.resembles ?? "") : words.states[line.state];
  if (text !== null) return (
    <li>
      <form onSubmit={(event) => { event.preventDefault(); done(); }}>
        <TextArea label={words.text} rows={3} autoFocus value={text} onChange={setText} maxLength={2000} onKeyDown={(event) => {
          if (event.key === "Escape") { event.preventDefault(); setText(null); }
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); done(); }
        }} />
        <div className="row-actions"><Button type="submit" small blocked={text.trim() ? null : strings.passwords.required}>{words.done}</Button><Button small look="quiet" onClick={() => setText(null)}>{strings.cancel}</Button></div>
      </form>
    </li>
  );
  const said = <><span>{line.text}</span>{line.at && <time dateTime={line.at}>{line.at}</time>}{why && <span className="help">{why}</span>}</>;
  return (
    <li>
      {/* A box that can never be ticked would only invite people to try. */}
      {line.state === "secret" ? <div className="import-secret">{said}</div> : (
        <>
          <label><input type="checkbox" checked={line.ticked} disabled={!canTick(line)} onChange={(event) => onChange({ ...line, ticked: event.target.checked })} /><span>{said}</span></label>
          <IconButton small icon="edit" label={words.edit(line.text)} hint={strings.edit} onClick={() => setText(line.text)} />
        </>
      )}
    </li>
  );
}

/** Has a model take the facts from running text, one piece after the other. What was found stays when it is stopped. `first`: how many lines were read from the text itself. */
function Split({ text, by, first, change }: { text: string; by: NonNullable<MemoryDrafts["splitBy"]>; first: number; change: (next: (lines: Line[]) => Line[]) => void }) {
  const [at, setAt] = useState<{ piece: number; of: number } | null>(null);
  const [result, setResult] = useState<{ facts: number; dropped: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** The round that may still write. A new one begins with each click, and none is left after Stop. */
  const round = useRef(0);
  useEffect(() => () => { round.current++; }, []);
  const stop = (): void => { round.current++; setAt(null); };
  const split = async (): Promise<void> => {
    const own = ++round.current;
    const pieces = piecesOf(text).filter((piece) => piece.trim());
    const sum = { facts: 0, dropped: 0 };
    let taken = "";
    setProblem(null);
    setResult(null);
    try {
      for (const [index, piece] of pieces.entries()) {
        setAt({ piece: index + 1, of: pieces.length });
        const { facts, dropped } = await call("memory.splitText", { text: piece, machine: by.machine });
        const drafts = facts.length ? (await call("memory.readImport", { text: facts.map((fact) => `- ${fact}`).join("\n") })).drafts : [];
        if (round.current !== own) return;
        if (drafts.length) {
          taken += piece;
          const done = taken;
          change((lines) => withoutSplit(added(lines, drafts), done, first));
        }
        sum.facts += drafts.length;
        sum.dropped += dropped;
        setResult({ ...sum });
      }
    } catch (error) { if (round.current === own) setProblem(explain(error)); }
    if (round.current === own) setAt(null);
  };
  return (
    <div className="import-split">
      <p>{words.splitHelp}</p>
      <div>
        {at ? <><span role="status">{words.splitting(at.piece, at.of)}</span><Button small onClick={stop}>{words.stop}</Button></> : <Button small needsServer onClick={() => void split()}>{words.split}</Button>}
      </div>
      <p className="help">{by.outside ? words.goesOutside(by.machine) : words.goes(by.machine)}</p>
      {result && !at && <p role="status">{result.facts ? words.splitDone(result.facts) : words.noFacts}{result.dropped > 0 && ` ${words.dropped(result.dropped)}`}</p>}
      {problem && <Notice tone="error">{problem}</Notice>}
    </div>
  );
}
