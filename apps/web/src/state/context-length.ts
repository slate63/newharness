import { type ConnectionModel, usualWindow } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { formatWindow } from "../ui/format.ts";

const words = strings.models.length;

/** How much the model takes and who says so, or what is assumed. Then what it could do at most, where that is more. */
export function contextFacts({ contextSize, contextMaximum }: Pick<ConnectionModel, "contextSize" | "contextMaximum">, byHand: boolean): string[] {
  const most = contextMaximum || Number.POSITIVE_INFINITY;
  const [chat, agent] = [usualWindow.chat, usualWindow.agent].map((size) => formatWindow(Math.min(size, most))) as [string, string];
  const assumed = chat === agent ? words.one(chat) : words.both(chat, agent);
  const inForce = contextSize ? (byHand ? words.byHand : words.reported)(formatWindow(contextSize)) : (contextMaximum ? words.unloaded : words.unstated)(assumed);
  return [inForce, ...(contextMaximum && contextMaximum > (contextSize || usualWindow.chat) ? [words.most(formatWindow(contextMaximum))] : [])];
}
