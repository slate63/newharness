import type { ConversationEvent, ModelRef } from "./entities.ts";

/** A name without what people leave out of it and programs add: the publisher, the variant after an @, the file ending, and capitals. */
export const bareModelName = (name: string): string => (name.split("/").at(-1) as string).replace(/@[^@]*$/, "").replace(/\.gguf$/i, "").toLowerCase();

const month = "(?:0[1-9]|1[0-2])";
const day = "(?:0[1-9]|[12]\\d|3[01])";
/** What programs put behind a name: a tag or the number of a loaded copy, or the date of a version, which some write as year and month alone. */
const addition = new RegExp(`^(?::.*|-(?:20\\d{2}-${month}-${day}|20\\d{2}${month}${day}|${month}${day}|2\\d${month}))$`, "s");

/** Endings that say how a file was packed or made smaller, or that the newest version is meant, but not which model it is. */
const packing = /^(?:gguf|mlx|awq|gptq|ud|i1|i?q\d\w*|b?f16|fp16|f32|fp8|int[48]|\d{1,2}bit|latest)$/;
/** Without all such endings, each of which has a hyphen or a dot before it. Looked at from the end piece by piece, so that a very long name takes no longer than reading it. */
function withoutPacking(name: string): string {
  let end = name.length;
  for (let at = end - 1; at >= 0; at--) {
    if (name[at] !== "-" && name[at] !== ".") continue;
    if (!packing.test(name.slice(at + 1, end))) break;
    end = at;
  }
  return name.slice(0, end);
}
/** They stand before a tag or at the end. */
function unpacked(name: string): string {
  const [model = "", ...tag] = bareModelName(name).split(/(?=:)/);
  const plain = withoutPacking(model);
  return plain === model ? withoutPacking([model, ...tag].join("")) : [plain, ...tag].join("");
}

/** Whether two names mean the same model: programs write the name they were asked for a little differently. */
export function sameModelName(a: string, b: string): boolean {
  const [short = "", long = ""] = [unpacked(a), unpacked(b)].sort((one, other) => one.length - other.length);
  return short === long || (short !== "" && long.startsWith(short) && addition.test(long.slice(short.length)));
}

/** `name`: the model that the program said it answered with. `asked`: the one it was asked for, which `name` is when that one is back. */
export type OtherName = { name: string; asked: string };
/**
 * The replies of a branch at which the program began to answer with another model than before, by their ids. The first reply of a model that was
 * asked for is held against the name asked for, so a change that the person chose is not among them.
 */
export function otherNames(path: readonly ConversationEvent[]): Map<string, OtherName> {
  const found = new Map<string, OtherName>();
  let begun: ModelRef | undefined;
  let before: OtherName | undefined;
  for (const event of path) {
    if (event.kind === "prefix") {
      const { model } = event.body;
      if (model.connectionId !== begun?.connectionId || model.model !== begun.model) before = undefined;
      begun = model;
    }
    if (event.kind !== "assistant") continue;
    const { model: asked, answeredBy, finish, startedBy } = event.body;
    // Nobody knows which model a reply was from that did not come to its end.
    if (startedBy || finish === "stopped" || finish === "failed") continue;
    const last = before?.asked === asked ? before : { name: asked, asked };
    const now = { name: answeredBy ?? asked, asked };
    const other = !sameModelName(now.name, last.name);
    if (other) found.set(event.id, now);
    // The name stays as it was first written, or small differences could add up to another one.
    before = other ? now : last;
  }
  return found;
}
