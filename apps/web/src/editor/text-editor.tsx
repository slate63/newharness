import { applyChanges, type TextChange } from "@newharness/documents";
import { type Ref, useCallback, useEffect, useEffectEvent, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import "../styles/code.css";
import "../styles/editor.css";
import { strings } from "../strings.ts";
import { Loading, Notice } from "../ui/parts.tsx";
import type { Editor, EditorLook } from "./editor.ts";
import { PlainEditor } from "./plain.tsx";

export type EditorChange = { text: string; changes: TextChange[] };
export type EditorHandle = {
  text: () => string;
  /** Brings in changes from elsewhere. They fit the text of this moment, are not told to `onChange`, and undo leaves them in place. */
  apply: (changes: TextChange[]) => void;
  /** Puts the cursor on a line, counted from 1, and shows it. */
  reveal: (line: number) => void;
  focus: () => void;
};
/** `onSave` says whether anybody saves, or the browser's own command would be lost for nothing. */
export type EditorEvents = { onChange: (change: EditorChange) => void; onSelect: (range: { from: number; to: number } | null) => void; onSave: () => boolean; /** Line numbers can be chosen when this is there: one by a press, several by a drag. The range is that of the lines. */ onLines?: (range: { from: number; to: number }) => void };
type Create = typeof import("./editor.ts").createEditor;

/**
 * A text that is written by hand. CodeMirror is loaded when the first one is drawn; a plain text field takes its place when that fails or `plain` is set.
 * `text`, with lines that end in \n, is what it begins with. After that it goes its own way, and what comes from elsewhere is brought in with `apply`.
 * `language` is a name, a path or a file ending. `readOnly` is the reason why nothing can be typed, which is shown above the text.
 */
export function TextEditor({ text, language, label, plain = false, readOnly = null, handle, ...listeners }: {
  text: string; language: string; label: string; plain?: boolean; readOnly?: string | null; onChange: (change: EditorChange) => void;
  onSelect?: (range: { from: number; to: number } | null) => void; onSave?: () => void; onLines?: EditorEvents["onLines"]; handle?: { current: EditorHandle | null };
}) {
  const [create, setCreate] = useState<Create | "failed" | null>(null);
  const now = useRef(text);
  const inner = useRef<EditorHandle>(null);
  /** What was asked for while the editor was still loading. */
  const waiting = useRef<((editor: EditorHandle) => void)[]>([]);
  const heard = useRef(listeners);
  useLayoutEffect(() => { heard.current = listeners; });
  const [events] = useState<EditorEvents>(() => ({
    onChange: (change) => { now.current = change.text; heard.current.onChange(change); },
    onSelect: (range) => heard.current.onSelect?.(range),
    onSave: () => { heard.current.onSave?.(); return heard.current.onSave !== undefined; },
    ...(listeners.onLines && { onLines: (range) => heard.current.onLines?.(range) }),
  }));

  useImperativeHandle(handle, () => {
    const soon = (action: (editor: EditorHandle) => void): void => { if (inner.current) action(inner.current); else waiting.current.push(action); };
    return {
      text: () => now.current,
      apply(changes) {
        now.current = applyChanges(now.current, changes);
        inner.current?.apply(changes);
      },
      reveal: (line) => soon((editor) => editor.reveal(line)),
      focus: () => soon((editor) => editor.focus()),
    };
  }, []);

  useEffect(() => {
    if (plain) return;
    let isGone = false;
    import("./editor.ts").then(({ createEditor }) => { if (!isGone) setCreate(() => createEditor); }, () => { if (!isGone) setCreate("failed"); });
    return () => { isGone = true; };
  }, [plain]);

  const isPlain = plain || create === "failed";
  useEffect(() => { if (inner.current) for (const action of waiting.current.splice(0)) action(inner.current); }, [isPlain, create]);

  /** The text an editor starts with. It is not always the first one: the plain field can take over later. */
  const begin = useCallback(() => now.current, []);
  const hint = useId();
  const look: EditorLook = { language, label, describedBy: hint, isReadOnly: readOnly !== null };
  return (
    <div className="text-editor">
      {readOnly && <Notice tone="warn"><span role="status">{readOnly}</span></Notice>}
      {isPlain ? <PlainEditor ref={inner} begin={begin} label={label} isReadOnly={look.isReadOnly} events={events} />
        : create ? <RichEditor ref={inner} create={create} begin={begin} look={look} events={events} onFail={() => setCreate("failed")} /> : <Loading />}
      {!isPlain && <p className="visually-hidden" id={hint}>{strings.items.editor.leave}</p>}
    </div>
  );
}

function RichEditor({ ref, create, begin, look, events, onFail }: {
  ref: Ref<EditorHandle>; create: Create; begin: () => string; look: EditorLook; events: EditorEvents; onFail: () => void;
}) {
  const place = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor>(null);
  const { language, label, describedBy, isReadOnly } = look;
  const open = useEffectEvent((make: Create) => {
    try {
      editor.current = make(place.current!, begin(), look, events);
    } catch (error) {
      console.error("The editor could not be started, so the plain text field is used.", error);
      onFail();
    }
  });
  useLayoutEffect(() => {
    open(create);
    return () => {
      editor.current?.close();
      editor.current = null;
    };
  }, [create]);
  // A new look needs no new editor, and what can be undone stays.
  useLayoutEffect(() => editor.current?.look({ language, label, describedBy, isReadOnly }), [language, label, describedBy, isReadOnly]);
  useImperativeHandle(ref, () => editor.current!, []);
  return <div ref={place} className="text-editor-place" />;
}
