import { useEffect, useRef } from "react";
import { changesBetween } from "../editor/rebase.ts";
import { type EditorHandle, TextEditor } from "../editor/text-editor.tsx";
import { usePlainEditor } from "../panel/plain-editor.ts";
import { linesAt, openComment, useCanComment } from "../state/comments.ts";
import { createStore, useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { closeLostFile, type FileEdit, isUnsaved, type Place, saveFile, takeTheirs, undoMyChanges, writeFile } from "../state/workfiles.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ActionButton, Badge, CopyButton, Notice } from "../ui/parts.tsx";
import { FileConflict } from "./file-conflict.tsx";

const words = strings.workfiles.edit;

/** What is selected in the text of the open file. Its button stands in the head of the file, outside the editor. */
const selected = createStore<{ from: number; to: number } | null>(null);
/** The server looks for the lines in the file, so they have to be saved. */
function commentOn(edit: FileEdit, { from, to }: { from: number; to: number }): void {
  if (isUnsaved(edit)) showToast("error", strings.comments.saveFirst);
  else openComment({ kind: "file", path: edit.path, side: "new", hash: edit.hash, ...linesAt(edit.text, from, to) });
}

/** The text of a file, written by hand and saved when the person says so. `onStale` asks the server what the file is now. */
export function FileEditor({ edit, place, onStale }: { edit: FileEdit; place: Place | null; onStale: () => void }) {
  const { path, text, problem, mixed, isGone, isSaving, changedBy } = edit;
  const theirs = edit.theirs?.text ?? null;
  const editor = useRef<EditorHandle>(null);
  const isPlain = usePlainEditor();
  const isComparing = theirs !== null;
  const canComment = useCanComment();
  // Another editor begins without a selection.
  useEffect(() => () => selected.set(null), [isComparing]);
  // What was typed is in both already. What came from elsewhere, or was taken back, is brought to the editor.
  useEffect(() => {
    const shown = editor.current;
    if (shown && shown.text() !== text) shown.apply(changesBetween(shown.text(), text));
  }, [text]);
  const wasComparing = useRef(false);
  useEffect(() => {
    if (wasComparing.current && !isComparing) editor.current?.focus();
    wasComparing.current = isComparing;
  }, [isComparing]);
  useEffect(() => { if (place?.line != null) editor.current?.reveal(place.line); }, [place]);
  return (
    <div className="file-editor">
      {problem && <Notice tone="error"><span role="alert">{problem}</span></Notice>}
      {isGone && (
        <Notice tone="warn" action={<span className="conflict-actions"><ActionButton small look="primary" blocked={isSaving ? strings.saving : null} action={saveFile}>{words.saveAgain}</ActionButton><Button small onClick={() => closeLostFile(edit)}>{strings.close}</Button></span>}>
          <span role="status">{words.deleted}</span>
        </Notice>
      )}
      {edit.theirs && theirs === null && (
        <Notice tone="warn" action={<span className="conflict-actions"><CopyButton text={text} label={strings.items.edit.copyText} /><Button small onClick={() => { if (!takeTheirs()) onStale(); }}>{words.takeTheirs}</Button></span>}>
          <span role="status">{words.changed(changedBy === "assistant" || changedBy === "command")} {words.noText}</span>
        </Notice>
      )}
      {mixed && <p className="help file-why">{words.mixed}</p>}
      {isComparing ? <FileConflict edit={edit} theirs={theirs} plain={isPlain} />
        : <TextEditor text={text} language={path} label={words.label(path)} plain={isPlain} handle={editor} onChange={({ text: next }) => writeFile(edit, next)} onSave={() => void saveFile()} onSelect={selected.set} {...(canComment && { onLines: (range) => commentOn(edit, range) })} />}
    </div>
  );
}

/** Stands in the head of the file. While the two texts are compared, their own buttons take its place. */
export function SaveActions({ edit }: { edit: FileEdit }) {
  const lines = useStore(selected);
  const canComment = useCanComment();
  if (edit.theirs || edit.isGone) return null;
  const isEdited = isUnsaved(edit);
  return (
    <>
      {isEdited && <Badge tone="accent">{words.edited}</Badge>}
      <Button small look="primary" needsServer blocked={edit.isSaving ? strings.saving : isEdited ? null : words.nothing} onClick={() => void saveFile()}>{strings.save}</Button>
      {isEdited && <Button small look="quiet" blocked={edit.isSaving ? strings.saving : null} onClick={undoMyChanges}>{words.undoAll}</Button>}
      {canComment && <Button small look="quiet" hint={strings.comments.onLinesHint} blocked={isEdited ? strings.comments.saveFirst : lines ? null : strings.comments.selectFirst} onClick={() => lines && commentOn(edit, lines)}>{strings.comments.onLines}</Button>}
    </>
  );
}
