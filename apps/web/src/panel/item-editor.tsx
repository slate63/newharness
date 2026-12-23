import type { PanelItem } from "@newharness/protocol";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { languageOfItem } from "../code/languages.ts";
import { TextEditor } from "../editor/text-editor.tsx";
import { attempt, call, explain } from "../state/calls.ts";
import { changeEdit, clashSeen, continueDraft, draftOf, dropDraft, editorOf, flushEdit, itemEdits, leaveEditor, openEditor, retrySave, startEdit, textOf } from "../state/item-edits.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ActionButton, Loading, Notice } from "../ui/parts.tsx";
import { rowOfLine } from "./grid-text.ts";
import { usePlainEditor } from "./plain-editor.ts";
import { SheetGrid } from "./sheet-grid.tsx";

const words = strings.items.edit;
/** From this width on there is room for the text and what it becomes beside each other. */
const roomForBoth = 900;

type Grid = { onEditAsText?: () => void };
/** The text of an item, saved by itself while it is written, and beside it the item as it is drawn. With `grid` a sheet is written in as cells, which are the result as well. */
export function ItemEditor({ item, result = null, grid }: { item: PanelItem; result?: ReactNode; grid?: Grid | undefined }) {
  const { id } = item;
  const edit = useStore(itemEdits, (all) => all[id]);
  const [problem, setProblem] = useState<string | null>(null);
  const isReady = edit !== undefined;
  useEffect(() => {
    if (isReady) return;
    let isWanted = true;
    startEdit(item).catch((error: unknown) => { if (isWanted) setProblem(explain(error)); });
    return () => { isWanted = false; };
  }, [isReady, item]);
  if (problem) return <Notice tone="error">{problem}</Notice>;
  return edit ? <Open key={id} item={item} state={edit.state} result={result} grid={grid} /> : <Loading />;
}

function Open({ item, state: { status, problem, clash }, result, grid }: { item: PanelItem; state: NonNullable<ReturnType<typeof itemEdits.get>[string]>["state"]; result: ReactNode; grid: Grid | undefined }) {
  const { id, title } = item;
  const place = useRef<HTMLDivElement>(null);
  const [isWide, setIsWide] = useState(false);
  const [side, setSide] = useState<"text" | "result">("text");
  const isPlain = usePlainEditor();
  const group = useId();
  const isGrid = grid !== undefined;
  useEffect(() => {
    openEditor(id);
    // A grid is there as soon as its item is shown, and must not take the focus from somebody who writes a message.
    if (!isGrid) editorOf(id)?.current?.focus();
    return () => leaveEditor(id);
  }, [id, isGrid]);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => { if (entry) setIsWide(entry.contentRect.width >= roomForBoth); });
    observer.observe(place.current!);
    return () => observer.disconnect();
  }, []);

  const isGone = status === "gone";
  const showsResult = !isGone && (isWide || side === "result");
  const showsText = isGone || isWide || side === "text";
  const trouble = status === "offline" ? words.offline : status === "refused" ? words.notSaved(problem) : null;
  const choose = (next: typeof side) => (): void => {
    setSide(next);
    if (next === "result") flushEdit(id);
  };
  // Only trouble is read out. That something was saved would interrupt whoever writes every few seconds.
  const saving = !isGone && (
    <>
      <span className={trouble ? "save-state save-trouble" : "save-state"}>{!trouble && (status === "saved" ? strings.saved : strings.saving)}<span role="status">{trouble}</span></span>
      {status === "refused" && <ActionButton small action={() => retrySave(id)}>{strings.retry}</ActionButton>}
    </>
  );
  const readOnly = isGone ? words.deleted : null;
  return (
    <div ref={place} className="item-editor">
      {!isGone && !isGrid && (
        <div className="item-editor-bar">
          {!isWide && (
            <div className="segments" role="radiogroup" aria-label={words.sides}>
              {(["text", "result"] as const).map((each) => <label key={each} className="segment"><input type="radio" name={group} checked={side === each} onChange={choose(each)} /><span>{words[each]}</span></label>)}
            </div>
          )}
          {saving}
        </div>
      )}
      {clash && !isGone && (
        <Notice tone="warn" action={<Button small onClick={() => { flushSync(() => { setSide("text"); clashSeen(id); }); const editor = editorOf(id)?.current; editor?.reveal(clash.line); editor?.focus(); }}>{isGrid ? strings.items.grid.goToRow : words.goToLine}</Button>}>
          <span role="status">{isGrid ? strings.items.grid.clash(clash.by === "model", rowOfLine(textOf(id), clash.line).row + 2) : words.clash(clash.by === "model", clash.line)}</span>
        </Notice>
      )}
      {grid ? (
        <SheetGrid
          text={textOf(id)} label={strings.items.grid.label(title || strings.panel.untitled)} readOnly={readOnly} aside={saving} handle={editorOf(id)!} onEditAsText={isGone ? undefined : grid.onEditAsText}
          onChange={({ changes }) => { changeEdit(id, changes); flushEdit(id); }}
        />
      ) : <div className="item-editor-sides">
        {/* The editor stays while the result is shown, and with it what can be undone. */}
        <div className="item-editor-text" hidden={!showsText}>
          <TextEditor
            text={textOf(id)} language={item.type === "html" ? "html" : languageOfItem(item)} label={words.label(title || strings.panel.untitled)} plain={isPlain} readOnly={readOnly}
            handle={editorOf(id)!} onChange={({ changes }) => changeEdit(id, changes)} onSave={() => flushEdit(id)}
          />
        </div>
        {showsResult && result}
      </div>}
    </div>
  );
}

/** Offers what was written before a reload. It says nothing when the server has that text after all. */
export function DraftOffer({ item, onUse, onDone }: { item: PanelItem; onUse: () => void; onDone: () => void }) {
  const { id, conversationId } = item;
  const [isKnown, setIsKnown] = useState(false);
  const done = useRef(onDone);
  useEffect(() => { done.current = onDone; });
  useEffect(() => {
    let isWanted = true;
    void attempt(async () => (await call("panel.content", { conversationId, id })).content === draftOf(id)?.text, () => undefined).then((isSaved) => {
      if (!isWanted) return;
      if (!isSaved) return setIsKnown(true);
      dropDraft(id);
      done.current();
    });
    return () => { isWanted = false; };
  }, [conversationId, id]);
  if (!isKnown) return null;
  return (
    <Notice tone="warn" action={
      <span className="item-draft-actions">
        <Button small look="primary" onClick={() => { continueDraft(item); onUse(); }}>{words.use}</Button>
        <Button small onClick={() => { dropDraft(id); onDone(); }}>{words.discard}</Button>
      </span>
    }><span role="status">{words.before}</span></Notice>
  );
}
