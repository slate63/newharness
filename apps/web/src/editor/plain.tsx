import { type Ref, useImperativeHandle, useRef, useState } from "react";
import { applyChanges } from "@newharness/documents";
import { moved, onlyChange } from "./rebase.ts";
import type { EditorEvents, EditorHandle } from "./text-editor.tsx";

/** The browser's own text field, for browsers and people the editor does not suit. It keeps its text itself, so the browser's undo works until something arrives from elsewhere. */
export function PlainEditor({ ref, begin, label, isReadOnly, events }: { ref: Ref<EditorHandle>; begin: () => string; label: string; isReadOnly: boolean; events: EditorEvents }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [text] = useState(begin);
  const now = useRef(text);
  useImperativeHandle(ref, () => ({
    text: () => now.current,
    apply(changes) {
      now.current = applyChanges(now.current, changes);
      const area = field.current;
      if (!area || !changes.length) return;
      const { selectionStart, selectionEnd, selectionDirection, scrollTop } = area;
      area.value = now.current;
      area.setSelectionRange(moved(selectionStart, changes), moved(selectionEnd, changes), selectionDirection);
      area.scrollTop = scrollTop;
    },
    reveal(line) {
      const area = field.current;
      if (!area) return;
      const lines = now.current.split("\n");
      const before = lines.slice(0, Math.max(line, 1) - 1);
      const at = Math.min(before.reduce((sum, each) => sum + each.length + 1, 0), now.current.length);
      area.setSelectionRange(at, at);
      // A text field cannot say where a line is, so this is near it when lines are wrapped.
      area.scrollTop = (before.length / lines.length) * area.scrollHeight - area.clientHeight / 2;
    },
    focus: () => field.current?.focus(),
  }), []);
  return (
    <textarea
      ref={field} className="text-editor-plain" aria-label={label} defaultValue={text} readOnly={isReadOnly}
      onChange={({ target }) => {
        const change = onlyChange(now.current, target.value);
        now.current = target.value;
        if (change) events.onChange({ text: target.value, changes: [change] });
      }}
      onSelect={({ currentTarget: { selectionStart: from, selectionEnd: to } }) => events.onSelect(from === to ? null : { from, to })}
      onKeyDown={(event) => { if (event.key.toLowerCase() === "s" && (event.metaKey || event.ctrlKey) && !event.altKey && events.onSave()) event.preventDefault(); }}
    />
  );
}
