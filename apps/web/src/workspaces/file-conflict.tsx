import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { Comparison } from "../editor/compare.ts";
import { PlainEditor } from "../editor/plain.tsx";
import { type FileEdit, saveFile, takeTheirs, writeFile } from "../state/workfiles.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ActionButton, Loading, Notice } from "../ui/parts.tsx";
import "../styles/code.css";
import "../styles/editor.css";

const words = strings.workfiles.edit;
/** From this width on there is room for two texts beside each other. */
const roomForBoth = 620;
type Create = typeof import("../editor/compare.ts").createComparison;

/** The file is another than the text began from. Both are shown, and neither is given up before the person has chosen. */
export function FileConflict({ edit, theirs, plain }: { edit: FileEdit; theirs: string; plain: boolean }) {
  const place = useRef<HTMLDivElement>(null);
  const [create, setCreate] = useState<Create | "failed" | null>(null);
  const [isWide, setIsWide] = useState<boolean | null>(null);
  const comparison = useRef<Comparison>(null);
  // What had the focus is gone.
  useEffect(() => place.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    if (plain) return undefined;
    let isGone = false;
    import("../editor/compare.ts").then(({ createComparison }) => { if (!isGone) setCreate(() => createComparison); }, () => { if (!isGone) setCreate("failed"); });
    return () => { isGone = true; };
  }, [plain]);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => { if (entry) setIsWide(entry.contentRect.width >= roomForBoth); });
    observer.observe(place.current!);
    return () => observer.disconnect();
  }, []);
  const write = (text: string): void => writeFile(edit, text);
  const isPlain = plain || create === "failed";
  return (
    <div ref={place} className="file-conflict" tabIndex={-1} role="group" aria-label={words.changed(edit.changedBy === "assistant" || edit.changedBy === "command")}>
      <Notice tone="warn">
        <span role="status"><b>{words.changed(edit.changedBy === "assistant" || edit.changedBy === "command")}</b> {words.choose}</span>
        <span className="conflict-actions">
          <ActionButton small look="primary" blocked={edit.isSaving ? strings.saving : null} action={saveFile}>{words.keepMine}</ActionButton>
          <Button small blocked={edit.isSaving ? strings.saving : null} onClick={takeTheirs}>{words.takeTheirs}</Button>
          {!isPlain && <Button small look="quiet" icon="down" onClick={() => comparison.current?.next()}>{words.next}</Button>}
        </span>
      </Notice>
      {isPlain ? <PlainSides key={theirs} theirs={theirs} mine={edit.text} onChange={write} />
        : create && isWide !== null ? <Sides key={`${isWide} ${theirs}`} create={create} theirs={theirs} edit={edit} isStacked={!isWide} onOpen={(next) => { comparison.current = next; }} onChange={write} onFail={() => setCreate("failed")} /> : <Loading />}
    </div>
  );
}

function Sides({ create, theirs, edit: { path, text }, isStacked, onOpen, onChange, onFail }: {
  create: Exclude<Create, "failed">; theirs: string; edit: FileEdit; isStacked: boolean; onOpen: (comparison: Comparison | null) => void; onChange: (text: string) => void; onFail: () => void;
}) {
  const place = useRef<HTMLDivElement>(null);
  const hint = useId();
  const changed = useEffectEvent(onChange);
  const opened = useEffectEvent(onOpen);
  const open = useEffectEvent((): Comparison | null => {
    try {
      return create(place.current!, { theirs, mine: text, language: path, labels: { theirs: words.theirs, mine: words.mine, take: words.takeLines }, describedBy: hint }, isStacked, (next) => changed(next));
    } catch (error) {
      console.error("The comparison could not be started, so plain text fields are used.", error);
      onFail();
      return null;
    }
  });
  useEffect(() => {
    const comparison = open();
    opened(comparison);
    return () => comparison?.close();
  }, []);
  return (
    <>
      {!isStacked && <div className="conflict-names" aria-hidden="true"><p className="conflict-name">{words.theirs}</p><p className="conflict-name">{words.mine}</p></div>}
      <div className="text-editor"><div ref={place} className="text-editor-place" /></div>
      <p className="visually-hidden" id={hint}>{strings.items.editor.leave}</p>
    </>
  );
}

/** Without the comparison the two texts stand below each other, and nothing marks where they differ. */
function PlainSides({ theirs, mine, onChange }: { theirs: string; mine: string; onChange: (text: string) => void }) {
  const events = { onSelect: () => undefined, onSave: () => true };
  return (
    <div className="text-editor">
      <p className="conflict-name">{words.theirs}</p>
      <PlainEditor ref={null} begin={() => theirs} label={words.theirs} isReadOnly events={{ ...events, onChange: () => undefined }} />
      <p className="conflict-name">{words.mine}</p>
      <PlainEditor ref={null} begin={() => mine} label={words.mine} isReadOnly={false} events={{ ...events, onChange: ({ text }) => onChange(text) }} />
    </div>
  );
}
