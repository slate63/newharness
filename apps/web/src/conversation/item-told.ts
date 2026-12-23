import { strings } from "../strings.ts";

/** One line for a notice about an item of the side panel: what the assistant was told that happened to it. Nothing for any other notice. */
export function itemTold(label: string, text: string): string | undefined {
  if (!/^panel(-outside|-added|-gone)?:/.test(label)) return undefined;
  // The first line is the app's own, and the title in it holds no quotation mark.
  const [, what = "", title = ""] = /^(The user (?:added|deleted|changed) |)[^"\n]*"([^"\n]*)"/.exec(text) ?? [];
  const words = strings.items.told;
  return (what.includes("added") ? words.added : what.includes("deleted") ? words.deleted : what ? words.changed : words.branch)(title);
}
