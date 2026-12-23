import type { ContextUse } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { formatNumber } from "../ui/format.ts";

const words = strings.chats;

/** `machine` is named only when the chat goes to another one. */
export type NextNames = { now: string; next: string; machine: string | null };

/** To the hundred, because it is an estimate. */
const about = (tokens: number): string => formatNumber(tokens < 1000 ? tokens : Math.round(tokens / 100) * 100);

/** What the person reads before another model takes over, one sentence or two on each line. */
export function nextModelText({ used, summary, pictures, assumed }: NonNullable<ContextUse["next"]>, { now, next, machine }: NextNames): string[] {
  const summaries = { none: null, old: words.summarisesFirst(now, next), new: words.summarisesItself(now, next), blocked: words.tooLongForNext(next) };
  return [words.answersNext(next, machine, about(used)), summaries[summary], pictures > 0 ? words.picturesNotShown(pictures) : null, assumed ? words.lengthUnknown(next) : null].filter((line) => line !== null);
}
