import type { ContextUse, ModelRef } from "@newharness/protocol";
import { updateConversation } from "../state/conversations.ts";
import { modelLabel, models } from "../state/models.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { ActionButton } from "../ui/parts.tsx";
import { nextModelText } from "./next-model-text.ts";

const words = strings.chats;

/** Says above the message box which model answers next and what that costs, and takes the choice back. `current`: the model that has answered so far. */
export function NextModelLine({ id, current, context }: { id: string; current: ModelRef; context: ContextUse }) {
  const connections = useStore(models, (state) => state.connections);
  const { next, compacting } = context;
  // While a summary is written the change is on its way, and there is nothing to choose.
  if (!next || compacting) return null;
  const machineOf = (ref: ModelRef) => connections?.find((each) => each.id === ref.connectionId)?.machine;
  const machine = machineOf(next.model);
  const now = modelLabel(current);
  const lines = nextModelText(next, { now, next: modelLabel(next.model), machine: machine === undefined || machine === machineOf(current) ? null : machine });
  return (
    <div className={`next-model ${next.summary === "blocked" ? "next-model-blocked" : ""}`} role="status">
      <div>{lines.map((line) => <p key={line}>{line}</p>)}</div>
      <ActionButton small hint={words.undoModelHint(now)} action={() => updateConversation({ id, model: current })}>{words.undoModel}</ActionButton>
    </div>
  );
}
