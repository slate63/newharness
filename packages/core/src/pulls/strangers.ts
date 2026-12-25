import type { Pull, PullFacts } from "@newharness/protocol";
import { visible } from "../built-in/words.ts";

/*
 * Whoever can write a remark on a pull request can hide words in it: in an HTML comment, which no page shows, or in characters that nobody sees.
 * The person is shown them, and a model never gets them.
 */

/** A browser takes `--!>` for the end too. One that is not closed hides everything after it. */
const comment = /<!--[\s\S]*?(?:--!?>|$)/g;
const unseen = /(?![\n\t])[\p{Cf}\p{Cc}\p{Zl}\p{Zp}\p{Co}\p{Default_Ignorable_Code_Point}]/gu;

/** A text of a host without what a person would not see in it. */
export function forModel(text: string): string {
  let left = text.replace(/\r\n?/g, "\n").replace(unseen, "");
  // What is left of two nested ones can be one again.
  for (let before = ""; before !== left;) { before = left; left = left.replace(comment, ""); }
  return left;
}
/** The same text with marks where something is hidden. A comment keeps its words, and is no comment any more. */
export const forPerson = (text: string): string => visible(text.replace(/\r\n?/g, "\n")).replace(comment, (whole) => `[hidden: ${whole.slice(4).replace(/--!?>$/, "").trim()}]`).replaceAll("<!--", "[hidden: ");

/** One line, such as a title or a name. */
const line = (text: string): string => forPerson(text).replace(/\s+/g, " ").trim();
/** Everything in a pull request that others wrote, as the person sees it. The names of its branches stay as they are, because they are used. */
export const shownToPerson = <Facts extends PullFacts | Pull>(pull: Facts): Facts => ({
  ...pull, title: line(pull.title), body: forPerson(pull.body), author: line(pull.author),
  checks: pull.checks.map((check) => ({ ...check, name: line(check.name) })),
  threads: pull.threads.map((thread) => ({ ...thread, path: line(thread.path), comments: thread.comments.map((remark) => ({ ...remark, author: line(remark.author), text: forPerson(remark.text) })) })),
});
