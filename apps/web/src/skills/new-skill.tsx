import { useState } from "react";
import { reviewFile, reviewTemplate } from "../state/skills.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { TextArea, TextField } from "../ui/field.tsx";
import { zipNewSkill } from "./files.ts";

const words = strings.skills;

export function NewSkillDialog({ projectId, onClose }: { projectId: string | null; onClose: () => void }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const badName = name !== "" && (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64);
  const blocked = busy ? words.scanning : badName ? words.badName : !name || !description.trim() ? strings.passwords.required : null;
  const check = async (): Promise<void> => {
    setBusy(true);
    const shown = await (body.trim() ? reviewFile(zipNewSkill(name, description.trim(), body), projectId) : reviewTemplate(name, description.trim(), projectId));
    setBusy(false);
    if (shown) onClose();
  };
  return (
    <Dialog title={words.newTitle} onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); if (!blocked) void check(); }}>
        <TextField label={words.name} value={name} onChange={setName} help={words.nameHelp} problem={badName ? words.badName : null} spellCheck={false} autoCapitalize="none" autoComplete="off" autoFocus />
        <TextArea label={words.description} value={description} onChange={setDescription} help={words.descriptionHelp} rows={3} maxLength={1024} />
        <TextArea label={words.body} value={body} onChange={setBody} help={words.bodyHelp} rows={8} />
        <div className="dialog-actions">
          <Button onClick={onClose}>{strings.cancel}</Button>
          <Button type="submit" look="primary" needsServer blocked={blocked}>{busy ? words.scanning : words.check}</Button>
        </div>
      </form>
    </Dialog>
  );
}
