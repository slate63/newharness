import type { ModelRef, ReasoningEffort } from "@newharness/protocol";
import { useState } from "react";
import { modelLabel, models, sameModel } from "../state/models.ts";
import { preferences } from "../state/preferences.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Notice } from "../ui/parts.tsx";
import { defaultModel, isChoosable } from "./model-menu.tsx";

/** Model and effort of something new: what was picked on this screen, else what counts for this person. `usual` is the model that counts then. */
export function useNewChatChoice<M extends ModelRef | null>(usual: M): { model: ModelRef | M; effort: ReasoningEffort; picked: boolean; pickModel: (ref: ModelRef) => void; pickEffort: (effort: ReasoningEffort) => void } {
  const own = useStore(preferences, ({ settings }) => settings?.newChat.effort);
  const [model, pickModel] = useState<ModelRef | null>(null);
  const [effort, pickEffort] = useState<ReasoningEffort | null>(null);
  return { model: model ?? usual, effort: effort ?? own ?? "medium", picked: model !== null, pickModel, pickEffort };
}

/** Says that the person's own model for new chats is not to be had, and which one on which machine takes its place. */
export function OwnModelAway() {
  const { connections, roles } = useStore(models);
  const own = useStore(preferences, ({ settings }) => settings?.newChat.model);
  if (!own || !connections || !roles || isChoosable(connections, own)) return null;
  const instead = defaultModel(connections, roles);
  // The main model counts for everyone, also when it can no longer be chosen. Then nothing takes its place.
  if (sameModel(own, instead)) return null;
  const machine = connections.find(({ id }) => id === instead?.connectionId)?.machine;
  return <Notice>{instead && machine !== undefined ? strings.chats.awayInstead(modelLabel(own), modelLabel(instead), machine) : strings.chats.awayAlone(modelLabel(own))}</Notice>;
}
