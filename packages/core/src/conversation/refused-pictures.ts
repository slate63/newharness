import type { ConversationEvent } from "@newharness/protocol";
import { ModelError } from "@newharness/runtime";
import { modelName } from "../files/made.ts";
import { isStep } from "./progress.ts";
import { type PicturePart, type Rendered, sameModel } from "./render.ts";
import type { EventOf } from "./store.ts";

/** The label of the notice that says which pictures were left out. */
export const pictureRefused = "picture-refused";

/** Answers with which programs refuse a picture. Not every one has a word for it, so nothing is concluded from theirs. */
const statuses: ReadonlySet<number | undefined> = new Set([400, 413, 415, 422, 500]);
/** Whether the refusal may be about a picture. One about the length is not. */
export const mayRefusePictures = (error: unknown): boolean => error instanceof ModelError && error.code === "refused" && statuses.has(error.status);

/** Each file once, although a scan has several pictures. */
export function filesIn({ messages }: Rendered): PicturePart[] {
  const parts = messages.flatMap(({ content }) => (typeof content === "string" ? [] : content.filter((part) => part.type === "picture")));
  return [...new Map(parts.map((part) => [part.id, part])).values()];
}

/** The pictures in a request that no finished reply of the present model has had. `renderOf` gives what the model was sent for the beginning of a branch. */
export function newPictures(path: readonly ConversationEvent[], rendered: Rendered, renderOf: (path: readonly ConversationEvent[]) => Rendered | undefined): PicturePart[] {
  const pictures = filesIn(rendered);
  if (!pictures.length) return [];
  // The newest reply under each beginning had all that the ones before it had. Under another beginning the model may have been said not to see.
  const newest = new Map<string, number>();
  let begun: EventOf<"prefix"> | undefined;
  for (const [index, event] of path.entries()) {
    if (event.kind === "prefix") begun = event;
    else if (begun && isStep(event) && sameModel(begun.body.model, rendered.prefix.body.model)) newest.set(begun.id, index);
  }
  const had = new Set([...newest.values()].flatMap((index) => { const sent = renderOf(path.slice(0, index)); return sent ? filesIn(sent).map(({ id }) => id) : []; }));
  return pictures.filter(({ id }) => !had.has(id));
}

/** The person and the model read the same words. */
export function refusedNotice(pictures: readonly PicturePart[]): EventOf<"notice">["body"] {
  const names = pictures.map(({ name }) => modelName(name));
  const said = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  return { label: pictureRefused, text: `The model program did not accept ${said}, so the model has not seen ${names.length > 1 ? "them" : "it"}.`, pictures: pictures.map(({ id }) => id) };
}
