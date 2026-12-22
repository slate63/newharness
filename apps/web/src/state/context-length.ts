import type { Connection, ConnectionModel } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { formatWindow } from "../ui/format.ts";

const words = strings.models.length;

/** Programs that give the length once a model is loaded. */
const tellsWhenLoaded = new Set<Connection["kind"]>(["llamacpp", "ollama", "lmstudio"]);
/** Whether to point out that a length can be entered. It would count for all models, so not where the program gives one or will give it. */
export function mayEnterLength({ kind, custom, models }: Pick<Connection, "kind" | "custom" | "models">): boolean {
  const chat = models.filter((model) => model.purpose === "chat");
  return custom.contextSize === null && chat.length > 0 && chat.every((model) => !model.contextSize) && (!tellsWhenLoaded.has(kind) || chat.some((model) => !model.contextMaximum));
}

/** How much the model takes and who says so, then what it could do at most, where that is more. A length that is only assumed is not shown. */
export function contextFacts({ contextSize, contextMaximum }: Pick<ConnectionModel, "contextSize" | "contextMaximum">, byHand: boolean): string[] {
  return [...(contextSize ? [(byHand ? words.byHand : words.reported)(formatWindow(contextSize))] : []), ...(contextMaximum && contextMaximum > (contextSize ?? 0) ? [words.most(formatWindow(contextMaximum))] : [])];
}
