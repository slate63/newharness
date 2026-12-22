import { useState } from "react";
import { Markdown } from "../markdown/markdown.tsx";
import { attempt } from "../state/calls.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { TextArea } from "../ui/field.tsx";
import { ActionButton, Notice } from "../ui/parts.tsx";
import { followSaved, type Edit } from "./merge-text.ts";

const words = strings.projects;

/** A long text that is saved only when asked, and that copes with being changed elsewhere meanwhile. */
export function EditableText({ label, help, saved, limit, rows, preview = false, onSave }: {
  label: string; help: string; saved: string; limit: number; rows: number; preview?: boolean; onSave: (text: string) => Promise<void>;
}) {
  const [edit, setEdit] = useState<Edit>({ base: saved, text: saved, outcome: "same" });
  const [reading, setReading] = useState(false);
  if (saved !== edit.base) setEdit(followSaved(edit.base, edit.text, saved));
  const changed = edit.text !== edit.base;
  const save = (): Promise<unknown> =>
    attempt(async () => {
      await onSave(edit.text);
      setEdit({ base: edit.text, text: edit.text, outcome: "same" });
    });
  return (
    <>
      {changed && edit.outcome !== "same" && (
        <Notice tone="warn" action={edit.outcome === "conflict" && <Button small onClick={() => setEdit({ base: saved, text: saved, outcome: "same" })}>{words.useNewest}</Button>}>
          <span role="status">{edit.outcome === "merged" ? words.merged : words.conflict}</span>
        </Notice>
      )}
      {reading ? (
        <div className="notes-preview">{edit.text.trim() ? <Markdown text={edit.text} /> : <p className="empty">{words.nothingToPreview}</p>}</div>
      ) : <TextArea label={label} help={help} rows={rows} maxLength={limit} value={edit.text} onChange={(text) => setEdit((previous) => ({ ...previous, text }))} />}
      <div className="part-actions">
        <ActionButton look="primary" blocked={changed ? null : strings.saved} action={save}>{strings.save}</ActionButton>
        {preview && <Button aria-pressed={reading} onClick={() => setReading(!reading)}>{reading ? words.write : words.preview}</Button>}
        {changed && <span className="help">{strings.settings.unsaved}</span>}
      </div>
    </>
  );
}
