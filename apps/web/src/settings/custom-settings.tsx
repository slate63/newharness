import { useState } from "react";
import { strings } from "../strings.ts";
import { Switch, TextArea, TextField } from "../ui/field.tsx";
import type { CustomProblems, CustomText } from "./custom.ts";

const words = strings.connectionCustom;

/** What an endpoint needs that differs from the usual, folded away unless something is set. */
export function CustomSettings({ text, problems, savedHeaders, offered, startOpen, onChange }: {
  text: CustomText; problems: CustomProblems; savedHeaders: string[]; /** What the program says it can do at once. */ offered: number | null; startOpen: boolean; onChange: (change: Partial<CustomText>) => void;
}) {
  const [open, setOpen] = useState(startOpen);
  const hasSaved = savedHeaders.length > 0;
  return (
    <details className="custom-settings" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{words.title}</summary>
      <div className="custom-fields">
        <p className="help">{words.help}</p>
        <TextField label={words.path} value={text.apiPath} onChange={(apiPath) => onChange({ apiPath })} maxLength={200} spellCheck={false} placeholder="/v1" help={words.pathHelp} />
        <TextArea label={words.models} rows={3} className="mono" spellCheck={false} value={text.modelNames} onChange={(modelNames) => onChange({ modelNames })} help={words.modelsHelp} problem={problems.modelNames} />
        <TextField label={words.window} inputMode="numeric" value={text.contextSize} onChange={(contextSize) => onChange({ contextSize })} help={words.windowHelp} problem={problems.contextSize} />
        <TextField label={words.atOnce} inputMode="numeric" value={text.requestsAtOnce} onChange={(requestsAtOnce) => onChange({ requestsAtOnce })} help={words.atOnceHelp} problem={problems.requestsAtOnce} />
        {offered !== null && <p className="help">{words.offers(offered)}{!problems.requestsAtOnce && Number(text.requestsAtOnce) > offered && ` ${words.usesOffered(offered)}`}</p>}
        <TextField label={words.program} type="url" value={text.programAddress} onChange={(programAddress) => onChange({ programAddress })} maxLength={500} spellCheck={false} placeholder="http://192.168.1.20:1234" help={words.programHelp} problem={problems.programAddress} />
        <TextArea label={words.body} rows={4} className="mono" spellCheck={false} value={text.extraBody} onChange={(extraBody) => onChange({ extraBody })} help={words.bodyHelp} problem={problems.extraBody} />
        <TextArea label={words.headers} rows={3} className="mono" spellCheck={false} autoComplete="off" value={text.headers} onChange={(headers) => onChange({ headers })} help={words.headersHelp} problem={problems.headers} />
        {hasSaved && <p className="help">{text.headers.trim() ? words.headersReplaced(savedHeaders.join(", ")) : words.headersKept(savedHeaders.join(", "))}</p>}
        {hasSaved && !text.headers.trim() && <Switch needsServer={false} label={words.headersRemove} checked={text.removeHeaders} onChange={(removeHeaders) => onChange({ removeHeaders })} />}
      </div>
    </details>
  );
}
