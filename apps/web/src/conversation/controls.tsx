import type { ModelRef, ReasoningEffort } from "@newharness/protocol";
import { findModel, modelLabel, models } from "../state/models.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Icon } from "../ui/icons.tsx";
import { Button } from "../ui/button.tsx";
import { MenuItem, Popover } from "../ui/popover.tsx";
import { begin } from "../voice/talk-session.ts";
import { useTalking } from "../voice/status.ts";
import { ModelMenu } from "./model-menu.tsx";

const words = strings.chat;
const efforts: ReasoningEffort[] = ["off", "low", "medium", "high"];

export function ModelPicker({ selected, onSelect }: { selected: ModelRef | null; onSelect: (ref: ModelRef) => void }) {
  const label = selected ? modelLabel(selected) : words.chooseModel;
  return (
    <Popover menu label={words.chooseModel} button={{ look: "quiet", small: true, className: "picker picker-model", "aria-label": `${words.model}: ${label}`, hint: label, children: <><Icon name="chip" size={16} /><span className="picker-text">{label}</span><Caret /></> }}>
      {(close) => <ModelMenu selected={selected} onSelect={(ref) => { close(); onSelect(ref); }} />}
    </Popover>
  );
}

/** Shown only for models known to support it. */
export function EffortPicker({ model, value, blocked, onSelect }: { model: ModelRef | null; value: ReasoningEffort; blocked?: string | null; onSelect: (effort: ReasoningEffort) => void }) {
  const connections = useStore(models, (state) => state.connections);
  if (findModel(connections, model)?.model.reasoning !== true) return null;
  return (
    <Popover menu label={words.effort} button={{ "aria-label": words.effortShort(words.efforts[value]), hint: words.effort, look: "quiet", small: true, className: "picker picker-effort", blocked, children: <><span className="picker-text"><span className="only-wide">{words.effortShort(words.efforts[value])}</span><span className="only-narrow">{words.efforts[value]}</span></span><Caret /></> }}>
      {(close) => efforts.map((effort) => <MenuItem key={effort} checked={effort === value} onSelect={() => { close(); onSelect(effort); }}>{words.efforts[effort]}</MenuItem>)}
    </Popover>
  );
}

/** Begins to talk in this chat. */
export function TalkButton({ id, blocked }: { id: string; blocked: string | null }) {
  const { offered, reason } = useTalking();
  const { talk, talkHint } = strings.voice.talk;
  if (!offered) return null;
  return <Button className="talk-button" look="quiet" small icon="talk" aria-label={talk} hint={talkHint} needsServer blocked={reason ?? blocked} onClick={() => void begin(id)}><span className="only-wide">{talk}</span></Button>;
}

const Caret = () => <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>;
