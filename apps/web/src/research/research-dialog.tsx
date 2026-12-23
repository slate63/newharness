import "../styles/research.css";
import type { ModelRef, ResearchSize } from "@newharness/protocol";
import { useId, useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { changeDraft, draftOf, drafts, isUnsent } from "../state/drafts.ts";
import { preferences, updatePreferences } from "../state/preferences.ts";
import { putResearch } from "../state/research.ts";
import { go } from "../state/route.ts";
import { useStore } from "../state/store.ts";
import { webStatus } from "../state/web.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { TextArea } from "../ui/field.tsx";
import { ActionButton } from "../ui/parts.tsx";
import { sizeLimits } from "./sizes.ts";

const words = strings.research;
const sizes: ResearchSize[] = ["short", "standard", "thorough"];
const shortest = 3, longest = 4000;

/** Asks for the question and how thorough it should be. What stands in the message box is the question. `model` counts only for a chat that does not exist yet. */
export function ResearchDialog({ draftId, projectId, model, onClose }: { draftId: string; projectId: string | null; model: ModelRef | null; onClose: () => void }) {
  const group = useId();
  const web = useStore(preferences, ({ settings }) => settings?.web);
  const service = useStore(webStatus, (status) => status?.service ?? "");
  const [taken] = useState(() => draftOf(drafts.get(), draftId).text);
  const [question, setQuestion] = useState(taken.trim());
  const [size, setSize] = useState<ResearchSize>("standard");
  const [useProject, setUseProject] = useState(false);
  const [withoutPlan, setWithoutPlan] = useState(web?.askBeforeResearch === false);
  const { length } = question.trim();
  const isNew = isUnsent(draftId);

  const start = (): Promise<unknown> => attempt(async () => {
    const started = await call("research.start", {
      conversationId: isNew ? null : draftId, question: question.trim(), size, askFirst: !withoutPlan, ...(useProject && { useProject }), ...(isNew && { projectId, ...(model && { model }) }),
    });
    putResearch(started);
    // What was written meanwhile on another page of the person's stays.
    changeDraft(draftId, (draft) => (draft.text === taken ? { ...draft, text: "" } : draft));
    onClose();
    if (isNew) go({ screen: "conversation", id: started.conversationId });
    // The tick stands there again the next time as it was left. Nobody waits for that.
    if (web && web.askBeforeResearch === withoutPlan) await attempt(() => updatePreferences({ web: { ...web, askBeforeResearch: !withoutPlan } }), () => undefined);
  });
  return (
    <Dialog title={words.title} onClose={onClose}>
      <p>{words.leaves(service)} {words.takes(sizeLimits[size].minutes)}</p>
      <TextArea label={words.question} rows={3} data-autofocus value={question} problem={length > longest ? words.tooLong : null} onChange={setQuestion} />
      <div className="research-sizes" role="radiogroup" aria-label={words.size}>
        {sizes.map((each) => {
          const { searches, pages, minutes } = sizeLimits[each];
          return (
            <label key={each} className="radio-card">
              <input type="radio" name={group} checked={each === size} onChange={() => setSize(each)} />
              <span><strong>{words.sizes[each]}</strong><small>{words.limits(searches, pages, minutes)}</small></span>
            </label>
          );
        })}
      </div>
      {projectId !== null && <label className="radio"><input type="checkbox" checked={useProject} aria-describedby={`${group}-files`} onChange={(event) => setUseProject(event.target.checked)} /><span>{words.projectFiles}<small id={`${group}-files`} className="help">{words.projectFilesHelp}</small></span></label>}
      <label className="radio"><input type="checkbox" checked={withoutPlan} onChange={(event) => setWithoutPlan(event.target.checked)} /><span>{words.withoutPlan}</span></label>
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" blocked={length < shortest ? words.needsQuestion : length > longest ? words.tooLong : null} action={start}>{words.start}</ActionButton>
      </div>
    </Dialog>
  );
}
